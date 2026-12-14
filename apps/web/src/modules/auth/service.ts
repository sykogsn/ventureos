import bcrypt from "bcryptjs";
import type { UserId, WorkspaceId } from "@/contracts";
import {
  createEvent,
  createId,
  ensureSchema,
  getPersistence,
  getPlatform,
  nowIso,
} from "@/platform";
import {
  acceptInvitationForNewAccount,
  previewWorkspaceInvitation,
  WorkspaceAccessError,
} from "@/modules/workspaces/access";
import { createWorkspace } from "@/modules/workspaces/service";
import type { AuthProvider } from "@/platform/persistence/repositories/ports";
import { decideGoogleSignIn } from "@/modules/auth/google-account";
import { sendAuthMail } from "@/modules/auth/mail";
import { assertOpenRegistrationAllowed } from "@/modules/auth/registration-policy";
import {
  createPasswordResetToken,
  hashPasswordResetToken,
  isPasswordResetLive,
  passwordResetExpiry,
} from "@/modules/auth/password-reset";
import { safeContinuationPath } from "@/lib/auth/next-path";

export type UserRecord = {
  id: UserId;
  email: string;
  name: string;
};

function normalizeEmail(email: string) {
  return email.trim().toLowerCase();
}

async function unusablePasswordHash() {
  return bcrypt.hash(crypto.randomUUID(), 12);
}

async function hasPasswordIdentity(userId: UserId) {
  const identities = await getPersistence().identities.listForUser(userId);
  return identities.some((item) => item.provider === "password");
}

export async function registerUser(input: {
  email: string;
  password: string;
  name: string;
  createPersonalWorkspace?: boolean;
}): Promise<UserRecord> {
  assertOpenRegistrationAllowed();
  await ensureSchema();
  const store = getPersistence();
  const platform = getPlatform();
  const email = normalizeEmail(input.email);
  const name = input.name.trim();

  const existing = await store.users.findByEmail(email);
  if (existing) {
    throw new Error("An account with that email already exists.");
  }

  const id = createId<UserId>();
  const passwordHash = await bcrypt.hash(input.password, 12);
  const createdAt = nowIso();

  await store.users.insert({
    id,
    email,
    name,
    passwordHash,
    createdAt,
  });
  await store.identities.insert({
    id: createId(),
    userId: id,
    provider: "password",
    providerSubject: email,
    secretHash: passwordHash,
    createdAt,
  });

  platform.knowledge.upsertEntity({
    id,
    kind: "user",
    label: name,
    properties: { email },
  });

  await platform.events.publish(
    createEvent("user.registered", { userId: id, email }, { actorId: id }),
  );

  if (input.createPersonalWorkspace !== false) {
    await createWorkspace({
      userId: id,
      name: `${name}'s workspace`,
    });
  }

  return { id, email, name };
}

export async function registerInvitedUser(input: {
  email: string;
  password: string;
  name: string;
  token: string;
}): Promise<{ user: UserRecord; workspaceId: WorkspaceId }> {
  const preview = await previewWorkspaceInvitation(input.token);
  if (!preview || preview.state !== "pending") {
    throw new Error(
      preview?.state === "revoked"
        ? "This invitation has been revoked."
        : preview?.state === "accepted"
          ? "This invitation has already been used."
          : preview?.state === "expired"
            ? "This invitation has expired."
            : "This invitation is invalid or has expired.",
    );
  }
  if (normalizeEmail(input.email) !== preview.email) {
    throw new Error("This invitation was sent to a different email.");
  }

  await ensureSchema();
  const email = normalizeEmail(input.email);
  const name = input.name.trim();
  const id = createId<UserId>();
  const passwordHash = await bcrypt.hash(input.password, 12);
  const createdAt = nowIso();
  const joined = await acceptInvitationForNewAccount({
    token: input.token,
    user: {
      id,
      email,
      name,
      passwordHash,
      createdAt,
    },
    identity: {
      id: createId(),
      userId: id,
      provider: "password",
      providerSubject: email,
      secretHash: passwordHash,
      createdAt,
    },
  }).catch(asAuthInvitationError);

  const platform = getPlatform();
  platform.knowledge.upsertEntity({
    id,
    kind: "user",
    label: name,
    properties: { email },
  });
  await platform.events.publish(
    createEvent("user.registered", { userId: id, email }, { actorId: id }),
  );

  return { user: { id, email, name }, workspaceId: joined.workspaceId };
}

export async function requestPasswordReset(input: {
  email: string;
  origin: string;
  next?: string | null;
}) {
  await ensureSchema();
  const store = getPersistence();
  const email = normalizeEmail(input.email);
  const user = await store.users.findByEmail(email);
  if (!user) {
    return;
  }

  await store.passwordResetTokens.deleteExpired(nowIso());
  await store.passwordResetTokens.deleteUnusedForUser(user.id);

  const token = createPasswordResetToken();
  const createdAt = nowIso();
  await store.passwordResetTokens.insert({
    id: createId(),
    userId: user.id,
    tokenHash: hashPasswordResetToken(token),
    expiresAt: passwordResetExpiry(),
    usedAt: null,
    createdAt,
  });

  const resetUrl = new URL("/reset-password", `${input.origin.replace(/\/$/, "")}/`);
  resetUrl.searchParams.set("token", token);
  const continued = safeContinuationPath(input.next);
  if (continued) {
    resetUrl.searchParams.set("next", continued);
  }
  await sendAuthMail({
    to: user.email,
    subject: "Reset your VentureOS password",
    text: `Use this link within one hour to choose a new password:\n\n${resetUrl.toString()}\n`,
  });
}

export async function resetPasswordWithToken(input: { token: string; password: string }) {
  await ensureSchema();
  const store = getPersistence();
  await store.passwordResetTokens.deleteExpired(nowIso());
  const row = await store.passwordResetTokens.findByTokenHash(
    hashPasswordResetToken(input.token),
  );

  if (!row || !isPasswordResetLive(row.expiresAt, row.usedAt, nowIso())) {
    throw new Error("This reset link is invalid or has expired.");
  }

  const user = await store.users.findById(row.userId);
  if (!user) {
    throw new Error("This reset link is invalid or has expired.");
  }

  const passwordHash = await bcrypt.hash(input.password, 12);
  await store.users.updatePasswordHash(user.id, passwordHash);

  const identities = await store.identities.listForUser(user.id);
  const passwordIdentity = identities.find((item) => item.provider === "password");
  if (passwordIdentity) {
    await store.identities.updateSecretHash(passwordIdentity.id, passwordHash);
  } else {
    await store.identities.insert({
      id: createId(),
      userId: user.id,
      provider: "password",
      providerSubject: user.email,
      secretHash: passwordHash,
      createdAt: nowIso(),
    });
  }

  await store.passwordResetTokens.markUsed(row.id, nowIso());
  await store.sessions.deleteByUserId(user.id);

  return { id: user.id, email: user.email, name: user.name };
}

export type GoogleSignInResult =
  | { status: "signed-in"; user: UserRecord; workspaceId?: WorkspaceId }
  | { status: "link-after-password"; email: string; subject: string; name: string };

function asAuthInvitationError(error: unknown): never {
  if (error instanceof WorkspaceAccessError) {
    throw new Error(error.message);
  }
  throw error;
}

function rejectedInvitationMessage(state: string | undefined) {
  if (state === "revoked") return "This invitation has been revoked.";
  if (state === "accepted") return "This invitation has been used.";
  if (state === "expired") return "This invitation has expired.";
  return "This invitation is invalid or has expired.";
}

export async function completeGoogleSignIn(
  profile: {
    subject: string;
    email: string;
    emailVerified: boolean;
    name: string;
  },
  options?: { invitationToken?: string },
): Promise<GoogleSignInResult> {
  await ensureSchema();
  const store = getPersistence();
  const email = normalizeEmail(profile.email);
  const googleIdentity = await store.identities.findByProvider("google", profile.subject);
  const emailOwner = await store.users.findByEmail(email);
  const decision = decideGoogleSignIn({
    emailVerified: profile.emailVerified,
    googleSubjectOwnerId: googleIdentity?.userId ?? null,
    emailOwner: emailOwner
      ? {
          id: emailOwner.id,
          hasPasswordIdentity: await hasPasswordIdentity(emailOwner.id),
        }
      : null,
  });

  if (decision.action === "reject") {
    throw new Error(
      decision.reason === "unverified-email"
        ? "Google did not verify that email."
        : "That email is already on a desk.",
    );
  }

  if (decision.action === "sign-in") {
    const user = await store.users.findById(decision.userId as UserId);
    if (!user) {
      throw new Error("Google sign-in could not complete.");
    }
    return { status: "signed-in", user: { id: user.id, email: user.email, name: user.name } };
  }

  if (decision.action === "link-after-password") {
    return {
      status: "link-after-password",
      email,
      subject: profile.subject,
      name: profile.name.trim() || email,
    };
  }

  const invitationToken = options?.invitationToken?.trim() ?? "";
  const name = profile.name.trim() || email;
  if (invitationToken) {
    const preview = await previewWorkspaceInvitation(invitationToken);
    if (!preview || preview.state !== "pending") {
      throw new Error(rejectedInvitationMessage(preview?.state));
    }
    if (preview.email !== email) {
      throw new Error("This invitation was sent to a different email.");
    }
    const id = createId<UserId>();
    const createdAt = nowIso();
    const joined = await acceptInvitationForNewAccount({
      token: invitationToken,
      user: {
        id,
        email,
        name,
        passwordHash: await unusablePasswordHash(),
        createdAt,
      },
      identity: {
        id: createId(),
        userId: id,
        provider: "google",
        providerSubject: profile.subject,
        secretHash: null,
        createdAt,
      },
    }).catch(asAuthInvitationError);
    const platform = getPlatform();
    platform.knowledge.upsertEntity({
      id,
      kind: "user",
      label: name,
      properties: { email },
    });
    await platform.events.publish(
      createEvent("user.registered", { userId: id, email, provider: "google" }, { actorId: id }),
    );
    return { status: "signed-in", user: { id, email, name }, workspaceId: joined.workspaceId };
  }

  assertOpenRegistrationAllowed();
  const id = createId<UserId>();
  const createdAt = nowIso();
  await store.users.insert({
    id,
    email,
    name,
    passwordHash: await unusablePasswordHash(),
    createdAt,
  });
  await store.identities.insert({
    id: createId(),
    userId: id,
    provider: "google",
    providerSubject: profile.subject,
    secretHash: null,
    createdAt,
  });

  const platform = getPlatform();
  platform.knowledge.upsertEntity({
    id,
    kind: "user",
    label: name,
    properties: { email },
  });
  await platform.events.publish(
    createEvent("user.registered", { userId: id, email, provider: "google" }, { actorId: id }),
  );
  await createWorkspace({
    userId: id,
    name: `${name}'s workspace`,
  });

  return { status: "signed-in", user: { id, email, name } };
}

export async function linkGoogleAfterPassword(input: {
  userId: UserId;
  email: string;
  subject: string;
}) {
  await ensureSchema();
  const store = getPersistence();
  const user = await store.users.findById(input.userId);
  if (!user || user.email !== normalizeEmail(input.email)) {
    return;
  }

  const existing = await store.identities.findByProvider("google", input.subject);
  if (existing) {
    return;
  }

  await store.identities.insert({
    id: createId(),
    userId: user.id,
    provider: "google",
    providerSubject: input.subject,
    secretHash: null,
    createdAt: nowIso(),
  });
}

export async function authenticateUser(input: {
  email: string;
  password: string;
}): Promise<UserRecord> {
  await ensureSchema();
  const store = getPersistence();
  const email = normalizeEmail(input.email);
  const identity = await store.identities.findByProvider("password", email);
  const user = identity
    ? await store.users.findById(identity.userId)
    : await store.users.findByEmail(email);

  if (!user) {
    throw new Error("Invalid email or password.");
  }

  const secret = identity?.secretHash ?? user.passwordHash;
  const matches = await bcrypt.compare(input.password, secret);
  if (!matches) {
    throw new Error("Invalid email or password.");
  }

  if (!identity) {
    await store.identities.insert({
      id: createId(),
      userId: user.id,
      provider: "password",
      providerSubject: email,
      secretHash: user.passwordHash,
      createdAt: nowIso(),
    });
  }

  const platform = getPlatform();
  await platform.events.publish(
    createEvent(
      "user.authenticated",
      { userId: user.id },
      { actorId: user.id },
    ),
  );

  return {
    id: user.id,
    email: user.email,
    name: user.name,
  };
}

export async function linkAuthIdentity(input: {
  userId: UserId;
  provider: Exclude<AuthProvider, "password">;
  providerSubject: string;
}) {
  await ensureSchema();
  const store = getPersistence();
  const existing = await store.identities.findByProvider(
    input.provider,
    input.providerSubject,
  );
  if (existing) {
    throw new Error("That identity is already linked.");
  }

  await store.identities.insert({
    id: createId(),
    userId: input.userId,
    provider: input.provider,
    providerSubject: input.providerSubject,
    secretHash: null,
    createdAt: nowIso(),
  });
}

export async function issueSession(user: UserRecord) {
  await ensureSchema();
  const store = getPersistence();
  await store.sessions.deleteExpired(nowIso());
  const id = createId();
  const createdAt = nowIso();
  const expiresAt = new Date(Date.now() + 14 * 24 * 60 * 60 * 1000).toISOString();
  await store.sessions.insert({
    id,
    userId: user.id,
    expiresAt,
    createdAt,
  });
  return id;
}
