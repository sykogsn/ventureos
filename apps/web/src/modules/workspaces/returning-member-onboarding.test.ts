import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { after, beforeEach, describe, it } from "node:test";
import type { Role, UserId, VentureId, WorkspaceId } from "@/contracts";
import type { PersistedVenture } from "@/platform/persistence/repositories/ports";
import { createId } from "@/platform/ids";
import { getPlatform } from "@/platform/kernel";
import { ensureSchema } from "@/platform/persistence/db";
import {
  getPersistence,
  resetPersistenceLifecycle,
} from "@/platform/persistence/repositories/sqlite";
import { takeAuthMailOutbox } from "@/modules/auth/mail";
import { requestPasswordReset } from "@/modules/auth/service";
import { listAuthorisedFrigoraVentures } from "@/modules/frigora/app/direct-access-resolve";
import { FRIGORA_DIRECT_ENTRY_PATH } from "@/modules/frigora/app/pwa/paths";
import { safeContinuationPath } from "@/lib/auth/next-path";
import {
  frigoraSignedInLoginRedirect,
  FRIGORA_DIRECT_ACCESS_HOSTNAME,
} from "@/modules/frigora/app/direct-access";
import {
  acceptWorkspaceInvitation,
  inviteWorkspaceMember,
  previewWorkspaceInvitation,
  removeWorkspaceMember,
} from "@/modules/workspaces/access";

const NOW = "2026-12-14T23:00:00.000Z";
const root = join(process.cwd(), "src");

function read(relative: string) {
  return readFileSync(join(root, relative), "utf8");
}

async function seedUser(email: string, name: string) {
  const id = createId<UserId>();
  await getPersistence().users.insert({
    id,
    email,
    name,
    passwordHash: "not-used",
    createdAt: NOW,
  });
  return id;
}

async function seedWorkspace(name: string, ownerId: UserId) {
  const id = createId<WorkspaceId>();
  await getPersistence().organisations.insert({
    id,
    name,
    slug: id,
    createdAt: NOW,
  });
  await getPersistence().memberships.insert({
    workspaceId: id,
    userId: ownerId,
    role: "owner",
    createdAt: NOW,
  });
  return id;
}

function ventureRow(overrides: Partial<PersistedVenture> = {}): PersistedVenture {
  return {
    id: "ven-returning" as VentureId,
    workspaceId: "ws-returning" as WorkspaceId,
    name: "Frigora Returning",
    slug: "frigora-returning",
    stage: "Idea",
    href: "/ventures/hq/frigora-returning",
    foundedAt: NOW,
    category: "Operations",
    owner: "Founder",
    hqSummary: "Open.",
    genome: {
      thesis: "Keep the cold chain honest.",
      category: "Operations",
      stage: "Idea",
      goal: "Admit operational identity.",
      posture: "human-led",
      risk: "focused",
      motion: "Serve refrigeration sites.",
      cadence: "Weekly",
    },
    mission: {
      today: {
        title: "",
        ask: "",
        whyNow: "",
        ifDeferred: "",
        timeNeeded: "",
        actionLabel: "",
        actionHref: "/dashboard",
        attention: "hold",
        founderAsk: "",
        active: false,
      },
      sprint: { name: "", objective: "", tasks: [] },
    },
    launchDraft: {},
    documents: { documents: [] },
    risk: { headline: "", signals: [] },
    definitionId: "frigora",
    definitionVersion: "0.2.0",
    lifecycle: "operating",
    createdAt: NOW,
    updatedAt: NOW,
    ...overrides,
  };
}

async function invite(
  actorId: UserId,
  workspaceId: WorkspaceId,
  email: string,
  role: Role,
) {
  takeAuthMailOutbox();
  await inviteWorkspaceMember({
    actorId,
    workspaceId,
    email,
    role,
    origin: "https://frigora.ventureoperatingsystem.co.za",
  });
  const mail = takeAuthMailOutbox()[0];
  assert.ok(mail);
  const encoded = mail.text.match(/token=([^&\s]+)/)?.[1];
  assert.ok(encoded);
  return decodeURIComponent(encoded);
}

describe("returning member Frigora onboarding (R4-FIX-01)", () => {
  after(() => {
    getPlatform().scheduler.stopAll();
  });

  beforeEach(async () => {
    await resetPersistenceLifecycle(":memory:");
    await ensureSchema();
    takeAuthMailOutbox();
  });

  it("reinstates a removed member as Admin and authorises the Frigora company", async () => {
    const ownerId = await seedUser("r4-owner@frigora.test", "Owner");
    const workspaceId = await seedWorkspace("Frigora Demo", ownerId);
    const ventureId = createId<VentureId>();
    await getPersistence().ventures.insert(
      ventureRow({
        id: ventureId,
        workspaceId,
        name: "Frigora Demo",
        slug: String(ventureId),
        href: `/ventures/${ventureId}`,
      }),
    );
    const returningId = await seedUser("returning@frigora.test", "Returning");
    await getPersistence().memberships.insert({
      workspaceId,
      userId: returningId,
      role: "member",
      createdAt: NOW,
    });

    await removeWorkspaceMember({
      actorId: ownerId,
      workspaceId,
      userId: returningId,
    });
    assert.deepEqual(await listAuthorisedFrigoraVentures(returningId), []);

    const token = await invite(ownerId, workspaceId, "returning@frigora.test", "admin");
    const preview = await previewWorkspaceInvitation(token);
    assert.equal(preview?.state, "pending");
    assert.equal(preview?.role, "admin");

    const accepted = await acceptWorkspaceInvitation({ userId: returningId, token });
    assert.equal(accepted.role, "admin");
    assert.equal(accepted.createdMembership, true);

    const authorised = await listAuthorisedFrigoraVentures(returningId);
    assert.equal(authorised.length, 1);
    assert.equal(authorised[0]?.id, ventureId);
    assert.equal(authorised[0]?.role, "admin");
  });

  it("preserves invitation continuation through password-reset email links", async () => {
    await seedUser("reset-invite@frigora.test", "Reset");
    const inviteNext = "/invite?token=pending-admin-invitation";
    await requestPasswordReset({
      email: "reset-invite@frigora.test",
      origin: "https://frigora.ventureoperatingsystem.co.za",
      next: inviteNext,
    });
    const [mail] = takeAuthMailOutbox();
    assert.ok(mail);
    assert.match(mail.text, /\/reset-password\?/);
    assert.match(mail.text, /token=/);
    assert.match(mail.text, /next=/);
    const nextParam = mail.text.match(/[?&]next=([^&\s]+)/)?.[1];
    assert.ok(nextParam);
    assert.equal(decodeURIComponent(nextParam), inviteNext);
    assert.equal(safeContinuationPath(decodeURIComponent(nextParam)), inviteNext);
  });

  it("keeps signed-in Frigora login defaults while requiring safe next for invite continuation", () => {
    assert.equal(
      frigoraSignedInLoginRedirect({
        host: FRIGORA_DIRECT_ACCESS_HOSTNAME,
        forwardedHost: null,
        pathname: "/login",
      }),
      FRIGORA_DIRECT_ENTRY_PATH,
    );
    assert.equal(
      safeContinuationPath(`/invite?token=abc`),
      "/invite?token=abc",
    );
    assert.notEqual(
      safeContinuationPath("/invite?token=abc"),
      FRIGORA_DIRECT_ENTRY_PATH,
    );
  });

  it("wires proxy, recovery screens, and Frigora empty-state guidance for invite continuation", () => {
    const proxy = read("proxy.ts");
    const screens = read("modules/auth/screens.tsx");
    const actions = read("modules/auth/actions.ts");
    const service = read("modules/auth/service.ts");
    const start = read("app/(app)/frigora/page.tsx");

    assert.match(proxy, /safeContinuationPath/);
    assert.match(proxy, /searchParams\.get\("next"\)/);
    assert.match(proxy, /frigoraSignedInLoginRedirect/);
    assert.match(screens, /forgot-password\?next=/);
    assert.match(screens, /name="next"/);
    assert.match(actions, /withSafeContinuation/);
    assert.match(actions, /safeContinuationPath\(formData\.get\("next"\)\)/);
    assert.match(service, /searchParams\.set\("next"/);
    assert.match(start, /invitation link from your email/);
    assert.match(start, /accept the\s+invitation/);
    assert.equal(start.includes("Found Company"), false);
    assert.equal(start.includes("automatic membership"), false);
  });
});
