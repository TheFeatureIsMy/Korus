// @effect-diagnostics nodeBuiltinImport:off globalDate:off -- Standalone zero-dependency Node 24 service.
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeSqlite from "node:sqlite";

export interface KorusUserRow {
  readonly id: string;
  readonly email: string;
  readonly displayName: string;
  readonly passwordHash: string;
  readonly createdAt: string;
}

export interface KorusEnvironmentRow {
  readonly environmentId: string;
  readonly userId: string;
  readonly label: string;
  readonly publicKey: string;
  readonly slug: string;
  readonly directHttpUrl: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly revokedAt: string | null;
}

export interface KorusMobileDeviceRow {
  readonly userId: string;
  readonly deviceId: string;
  readonly platform: "ios" | "android";
  readonly bundleId: string | null;
  readonly pushToken: string | null;
  readonly preferencesJson: string;
  readonly updatedAt: string;
}

export interface KorusDeviceApprovalRow {
  readonly id: string;
  readonly userId: string;
  readonly environmentId: string;
  readonly deviceLabel: string;
  readonly verificationCode: string;
  readonly publicJwk: string;
  readonly status: "pending" | "approved" | "denied";
  readonly sealedCredential: string | null;
  readonly createdAt: string;
  readonly expiresAt: string;
}

export interface KorusCloudStore {
  readonly close: () => void;
  readonly createUser: (input: {
    readonly email: string;
    readonly passwordHash: string;
    readonly displayName: string;
  }) => KorusUserRow | null;
  readonly findUserByEmail: (email: string) => KorusUserRow | null;
  readonly findUserById: (id: string) => KorusUserRow | null;
  readonly saveRefreshToken: (input: {
    readonly tokenHash: string;
    readonly userId: string;
    readonly expiresAt: string;
  }) => void;
  readonly consumeRefreshToken: (tokenHash: string) => { readonly userId: string } | null;
  readonly upsertEnvironment: (input: {
    readonly userId: string;
    readonly environmentId: string;
    readonly label: string;
    readonly publicKey: string;
    readonly directHttpUrl?: string | null;
  }) => KorusEnvironmentRow;
  readonly listUserEnvironments: (userId: string) => ReadonlyArray<KorusEnvironmentRow>;
  readonly findEnvironmentById: (
    userId: string,
    environmentId: string,
  ) => KorusEnvironmentRow | null;
  readonly findEnvironmentBySlug: (slug: string) => KorusEnvironmentRow | null;
  readonly revokeEnvironment: (userId: string, environmentId: string) => boolean;
  readonly upsertMobileDevice: (input: {
    readonly userId: string;
    readonly deviceId: string;
    readonly platform: "ios" | "android";
    readonly bundleId?: string | null;
    readonly pushToken?: string | null;
    readonly preferencesJson: string;
  }) => KorusMobileDeviceRow;
  readonly deleteMobileDevice: (userId: string, deviceId: string) => boolean;
  readonly listMobileDevices: (userId: string) => ReadonlyArray<KorusMobileDeviceRow>;
  readonly recordAgentActivity: (input: {
    readonly userId: string;
    readonly environmentId: string;
    readonly encryptedPayload: string;
  }) => { readonly id: number; readonly createdAt: string };
  readonly createDeviceApproval: (input: {
    readonly userId: string;
    readonly environmentId: string;
    readonly deviceLabel: string;
    readonly verificationCode: string;
    readonly publicJwk: string;
    readonly expiresAt: string;
  }) => KorusDeviceApprovalRow | null;
  readonly listPendingDeviceApprovals: (
    userId: string,
    environmentId: string,
    now: string,
  ) => ReadonlyArray<KorusDeviceApprovalRow>;
  readonly findDeviceApproval: (
    userId: string,
    environmentId: string,
    requestId: string,
  ) => KorusDeviceApprovalRow | null;
  readonly decideDeviceApproval: (input: {
    readonly userId: string;
    readonly environmentId: string;
    readonly requestId: string;
    readonly status: "approved" | "denied";
    readonly sealedCredential: string | null;
    readonly now: string;
  }) => KorusDeviceApprovalRow | null;
}

function generateEnvironmentSlug(label: string): string {
  const base = label
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 18);
  const suffix = NodeCrypto.randomBytes(4).toString("hex");
  return base ? `${base}-${suffix}` : `env-${suffix}`;
}

export function openKorusCloudStore(dataDir: string): KorusCloudStore {
  NodeFS.mkdirSync(dataDir, { recursive: true });
  const dbPath = NodePath.join(dataDir, "korus-cloud.sqlite");
  const db = new NodeSqlite.DatabaseSync(dbPath);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA foreign_keys = ON;

    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      email TEXT NOT NULL UNIQUE,
      display_name TEXT NOT NULL,
      password_hash TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS refresh_tokens (
      token_hash TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      expires_at TEXT NOT NULL,
      revoked_at TEXT
    );

    CREATE TABLE IF NOT EXISTS environments (
      environment_id TEXT NOT NULL,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      label TEXT NOT NULL,
      public_key TEXT NOT NULL,
      slug TEXT NOT NULL UNIQUE,
      direct_http_url TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      revoked_at TEXT,
      PRIMARY KEY (user_id, environment_id)
    );
    CREATE INDEX IF NOT EXISTS idx_environments_slug ON environments(slug);

    CREATE TABLE IF NOT EXISTS mobile_devices (
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      device_id TEXT NOT NULL,
      platform TEXT NOT NULL,
      bundle_id TEXT,
      push_token TEXT,
      preferences_json TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (user_id, device_id)
    );

    CREATE TABLE IF NOT EXISTS agent_activities (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      environment_id TEXT NOT NULL,
      encrypted_payload TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS device_approvals (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      environment_id TEXT NOT NULL,
      device_label TEXT NOT NULL,
      verification_code TEXT NOT NULL,
      public_jwk TEXT NOT NULL,
      status TEXT NOT NULL,
      sealed_credential TEXT,
      created_at TEXT NOT NULL,
      expires_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_device_approvals_pending
      ON device_approvals(user_id, environment_id, status, expires_at);
  `);

  const nowIso = () => new Date().toISOString();

  const mapUser = (row: Record<string, unknown>): KorusUserRow => ({
    id: String(row.id),
    email: String(row.email),
    displayName: String(row.display_name),
    passwordHash: String(row.password_hash),
    createdAt: String(row.created_at),
  });

  const mapEnvironment = (row: Record<string, unknown>): KorusEnvironmentRow => ({
    environmentId: String(row.environment_id),
    userId: String(row.user_id),
    label: String(row.label),
    publicKey: String(row.public_key),
    slug: String(row.slug),
    directHttpUrl: row.direct_http_url == null ? null : String(row.direct_http_url),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
    revokedAt: row.revoked_at == null ? null : String(row.revoked_at),
  });

  const mapDeviceApproval = (row: Record<string, unknown>): KorusDeviceApprovalRow => ({
    id: String(row.id),
    userId: String(row.user_id),
    environmentId: String(row.environment_id),
    deviceLabel: String(row.device_label),
    verificationCode: String(row.verification_code),
    publicJwk: String(row.public_jwk),
    status: row.status === "approved" || row.status === "denied" ? row.status : "pending",
    sealedCredential: row.sealed_credential == null ? null : String(row.sealed_credential),
    createdAt: String(row.created_at),
    expiresAt: String(row.expires_at),
  });

  const mapDevice = (row: Record<string, unknown>): KorusMobileDeviceRow => ({
    userId: String(row.user_id),
    deviceId: String(row.device_id),
    platform: String(row.platform) === "android" ? "android" : "ios",
    bundleId: row.bundle_id == null ? null : String(row.bundle_id),
    pushToken: row.push_token == null ? null : String(row.push_token),
    preferencesJson: String(row.preferences_json),
    updatedAt: String(row.updated_at),
  });

  return {
    close: () => db.close(),
    createUser: ({ email, passwordHash, displayName }) => {
      const normalized = email.trim().toLowerCase();
      const existing = db.prepare("SELECT id FROM users WHERE email = ?").get(normalized);
      if (existing) return null;
      const id = `usr_${NodeCrypto.randomUUID().replace(/-/g, "")}`;
      const createdAt = nowIso();
      db.prepare(
        "INSERT INTO users (id, email, display_name, password_hash, created_at) VALUES (?, ?, ?, ?, ?)",
      ).run(id, normalized, displayName.trim() || normalized, passwordHash, createdAt);
      return {
        id,
        email: normalized,
        displayName: displayName.trim() || normalized,
        passwordHash,
        createdAt,
      };
    },
    findUserByEmail: (email) => {
      const row = db
        .prepare("SELECT * FROM users WHERE email = ?")
        .get(email.trim().toLowerCase()) as Record<string, unknown> | undefined;
      return row ? mapUser(row) : null;
    },
    findUserById: (id) => {
      const row = db.prepare("SELECT * FROM users WHERE id = ?").get(id) as
        | Record<string, unknown>
        | undefined;
      return row ? mapUser(row) : null;
    },
    saveRefreshToken: ({ tokenHash, userId, expiresAt }) => {
      db.prepare(
        "INSERT INTO refresh_tokens (token_hash, user_id, expires_at, revoked_at) VALUES (?, ?, ?, NULL)",
      ).run(tokenHash, userId, expiresAt);
    },
    consumeRefreshToken: (tokenHash) => {
      const row = db
        .prepare("SELECT user_id, expires_at, revoked_at FROM refresh_tokens WHERE token_hash = ?")
        .get(tokenHash) as Record<string, unknown> | undefined;
      if (!row || row.revoked_at != null) return null;
      const now = nowIso();
      if (String(row.expires_at) <= now) return null;
      db.prepare("UPDATE refresh_tokens SET revoked_at = ? WHERE token_hash = ?").run(
        now,
        tokenHash,
      );
      return { userId: String(row.user_id) };
    },
    upsertEnvironment: ({ userId, environmentId, label, publicKey, directHttpUrl = null }) => {
      const now = nowIso();
      const existing = db
        .prepare("SELECT * FROM environments WHERE user_id = ? AND environment_id = ?")
        .get(userId, environmentId) as Record<string, unknown> | undefined;
      if (existing) {
        db.prepare(
          `UPDATE environments
           SET label = ?, public_key = ?, direct_http_url = ?, updated_at = ?, revoked_at = NULL
           WHERE user_id = ? AND environment_id = ?`,
        ).run(label, publicKey, directHttpUrl, now, userId, environmentId);
        return mapEnvironment(
          db
            .prepare("SELECT * FROM environments WHERE user_id = ? AND environment_id = ?")
            .get(userId, environmentId) as Record<string, unknown>,
        );
      }
      const slug = generateEnvironmentSlug(label);
      db.prepare(
        `INSERT INTO environments
         (environment_id, user_id, label, public_key, slug, direct_http_url, created_at, updated_at, revoked_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL)`,
      ).run(environmentId, userId, label, publicKey, slug, directHttpUrl, now, now);
      return {
        environmentId,
        userId,
        label,
        publicKey,
        slug,
        directHttpUrl,
        createdAt: now,
        updatedAt: now,
        revokedAt: null,
      };
    },
    listUserEnvironments: (userId) => {
      const rows = db
        .prepare(
          "SELECT * FROM environments WHERE user_id = ? AND revoked_at IS NULL ORDER BY updated_at DESC",
        )
        .all(userId) as Array<Record<string, unknown>>;
      return rows.map(mapEnvironment);
    },
    findEnvironmentById: (userId, environmentId) => {
      const row = db
        .prepare(
          "SELECT * FROM environments WHERE user_id = ? AND environment_id = ? AND revoked_at IS NULL",
        )
        .get(userId, environmentId) as Record<string, unknown> | undefined;
      return row ? mapEnvironment(row) : null;
    },
    findEnvironmentBySlug: (slug) => {
      const row = db
        .prepare("SELECT * FROM environments WHERE slug = ? AND revoked_at IS NULL")
        .get(slug) as Record<string, unknown> | undefined;
      return row ? mapEnvironment(row) : null;
    },
    revokeEnvironment: (userId, environmentId) => {
      const result = db
        .prepare(
          "UPDATE environments SET revoked_at = ?, updated_at = ? WHERE user_id = ? AND environment_id = ? AND revoked_at IS NULL",
        )
        .run(nowIso(), nowIso(), userId, environmentId);
      return result.changes > 0;
    },
    upsertMobileDevice: ({
      userId,
      deviceId,
      platform,
      bundleId = null,
      pushToken = null,
      preferencesJson,
    }) => {
      const updatedAt = nowIso();
      db.prepare(
        `INSERT INTO mobile_devices (user_id, device_id, platform, bundle_id, push_token, preferences_json, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(user_id, device_id) DO UPDATE SET
           platform = excluded.platform,
           bundle_id = excluded.bundle_id,
           push_token = excluded.push_token,
           preferences_json = excluded.preferences_json,
           updated_at = excluded.updated_at`,
      ).run(userId, deviceId, platform, bundleId, pushToken, preferencesJson, updatedAt);
      return {
        userId,
        deviceId,
        platform,
        bundleId,
        pushToken,
        preferencesJson,
        updatedAt,
      };
    },
    deleteMobileDevice: (userId, deviceId) => {
      const result = db
        .prepare("DELETE FROM mobile_devices WHERE user_id = ? AND device_id = ?")
        .run(userId, deviceId);
      return result.changes > 0;
    },
    listMobileDevices: (userId) => {
      const rows = db
        .prepare("SELECT * FROM mobile_devices WHERE user_id = ? ORDER BY updated_at DESC")
        .all(userId) as Array<Record<string, unknown>>;
      return rows.map(mapDevice);
    },
    recordAgentActivity: ({ userId, environmentId, encryptedPayload }) => {
      const createdAt = nowIso();
      const result = db
        .prepare(
          "INSERT INTO agent_activities (user_id, environment_id, encrypted_payload, created_at) VALUES (?, ?, ?, ?)",
        )
        .run(userId, environmentId, encryptedPayload, createdAt);
      return { id: Number(result.lastInsertRowid), createdAt };
    },
    createDeviceApproval: ({
      userId,
      environmentId,
      deviceLabel,
      verificationCode,
      publicJwk,
      expiresAt,
    }) => {
      const now = nowIso();
      db.prepare("DELETE FROM device_approvals WHERE user_id = ? AND expires_at < ?").run(
        userId,
        now,
      );
      const pending = db
        .prepare(
          "SELECT COUNT(*) AS count FROM device_approvals WHERE user_id = ? AND environment_id = ? AND status = 'pending' AND expires_at > ?",
        )
        .get(userId, environmentId, now) as { count: number };
      if (Number(pending.count) >= 5) return null;
      const id = `apr_${NodeCrypto.randomUUID().replace(/-/g, "")}`;
      db.prepare(
        `INSERT INTO device_approvals
         (id, user_id, environment_id, device_label, verification_code, public_jwk, status, sealed_credential, created_at, expires_at)
         VALUES (?, ?, ?, ?, ?, ?, 'pending', NULL, ?, ?)`,
      ).run(id, userId, environmentId, deviceLabel, verificationCode, publicJwk, now, expiresAt);
      return {
        id,
        userId,
        environmentId,
        deviceLabel,
        verificationCode,
        publicJwk,
        status: "pending",
        sealedCredential: null,
        createdAt: now,
        expiresAt,
      };
    },
    listPendingDeviceApprovals: (userId, environmentId, now) => {
      const rows = db
        .prepare(
          "SELECT * FROM device_approvals WHERE user_id = ? AND environment_id = ? AND status = 'pending' AND expires_at > ? ORDER BY created_at ASC",
        )
        .all(userId, environmentId, now) as Array<Record<string, unknown>>;
      return rows.map(mapDeviceApproval);
    },
    findDeviceApproval: (userId, environmentId, requestId) => {
      const row = db
        .prepare(
          "SELECT * FROM device_approvals WHERE id = ? AND user_id = ? AND environment_id = ?",
        )
        .get(requestId, userId, environmentId) as Record<string, unknown> | undefined;
      return row ? mapDeviceApproval(row) : null;
    },
    decideDeviceApproval: ({ userId, environmentId, requestId, status, sealedCredential, now }) => {
      const result = db
        .prepare(
          `UPDATE device_approvals
           SET status = ?, sealed_credential = ?
           WHERE id = ? AND user_id = ? AND environment_id = ? AND status = 'pending' AND expires_at > ?`,
        )
        .run(status, sealedCredential, requestId, userId, environmentId, now);
      if (result.changes === 0) return null;
      const row = db
        .prepare(
          "SELECT * FROM device_approvals WHERE id = ? AND user_id = ? AND environment_id = ?",
        )
        .get(requestId, userId, environmentId) as Record<string, unknown> | undefined;
      return row ? mapDeviceApproval(row) : null;
    },
  };
}
