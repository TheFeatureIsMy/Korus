import { assert, describe, it } from "@effect/vitest";

import {
  qoderOpenApiHosts,
  qoderPlanLabel,
  qoderQuotaResetsAt,
  qoderQuotaResponseToLimits,
  qoderStatusIdentity,
  readQoderOpenApiHostsFromCache,
} from "./quota.ts";

const checkedAt = "2026-12-26T00:00:00.000Z";

describe("Qoder credits", () => {
  it("omits an empty plan grant and keeps the org package", () => {
    const limits = qoderQuotaResponseToLimits(
      {
        userType: "teams",
        totalUsagePercentage: 0,
        isQuotaExceeded: false,
        userQuota: { total: 0, used: 0, remaining: 0, percentage: 0, unit: "credits" },
        orgResourcePackage: {
          total: 125000,
          used: 0,
          remaining: 125000,
          percentage: 0,
          unit: "credits",
        },
      },
      checkedAt,
    );
    assert.deepEqual(
      limits?.windows.map((window) => [window.id, window.usedPercent]),
      [
        ["credits", 0],
        ["org-resource-package", 0],
      ],
    );
    const org = limits?.windows.find((window) => window.id === "org-resource-package");
    assert.equal(org?.label, "Org Resource Package");
    assert.equal(org?.usedAmount, 0);
    assert.equal(org?.allowance, 125000);
    assert.equal(org?.amountUnit, "credits");
    const rollup = limits?.windows.find((window) => window.id === "credits");
    assert.equal(rollup?.usedAmount, 0);
    assert.equal(rollup?.allowance, 125000);
  });

  it("weights stacked pools and does not mark the account exceeded while one remains", () => {
    const limits = qoderQuotaResponseToLimits(
      {
        user_quota: { total: 100, used: 100, percentage: 1 },
        org_resource_package: { cap: 100, used: 0, remaining: 100, percentage: 0 },
        is_quota_exceeded: false,
      },
      checkedAt,
    );
    assert.deepEqual(
      limits?.windows.map((window) => [window.id, window.usedPercent]),
      [
        ["credits", 50],
        ["org-resource-package", 0],
        ["plan-credits", 100],
      ],
    );
    assert.equal(
      limits?.windows.some((window) => window.id === "quota-exceeded"),
      false,
    );
    assert.equal(limits?.windows.find((window) => window.id === "plan-credits")?.usedAmount, 100);
    assert.equal(limits?.windows.find((window) => window.id === "plan-credits")?.allowance, 100);
    assert.equal(limits?.windows.find((window) => window.id === "credits")?.allowance, 200);
    assert.equal(limits?.windows.find((window) => window.id === "credits")?.usedAmount, 100);
  });

  it("scales a 0–1 percentage when the bucket has no size", () => {
    const limits = qoderQuotaResponseToLimits({ addOnQuota: { percentage: 0.66 } }, checkedAt);
    assert.equal(limits?.windows.find((window) => window.id === "add-on-credits")?.usedPercent, 66);
    assert.equal(
      limits?.windows.find((window) => window.id === "add-on-credits")?.allowance,
      undefined,
    );
  });

  it("treats an explicit exceeded flag as no remaining credits", () => {
    const limits = qoderQuotaResponseToLimits(
      {
        isQuotaExceeded: true,
        orgResourcePackage: { total: 100, used: 10, percentage: 0.1 },
      },
      checkedAt,
    );
    assert.equal(limits?.windows.find((window) => window.id === "credits")?.usedPercent, 100);
    assert.equal(
      limits?.windows.find((window) => window.id === "quota-exceeded")?.usedPercent,
      100,
    );
    assert.equal(
      limits?.windows.find((window) => window.id === "org-resource-package")?.usedPercent,
      10,
    );
  });

  it("accepts a unix expiry and ignores the CLI's unlimited sentinel", () => {
    assert.equal(qoderQuotaResetsAt(1_700_000_000_000), "2023-11-14T22:13:20.000Z");
    assert.equal(qoderQuotaResetsAt(1_700_000_000), "2023-11-14T22:13:20.000Z");
    assert.equal(qoderQuotaResetsAt(325036512e5), undefined);
    assert.equal(qoderQuotaResetsAt(0), undefined);
  });

  it("names the plan from user type and ignores a generic account type", () => {
    assert.equal(qoderPlanLabel({ userType: "teams" }), "Teams");
    assert.equal(qoderPlanLabel({ userType: "user", planTierName: "Pro" }), "Pro");
    assert.equal(qoderPlanLabel({ userType: "user" }), null);
    assert.equal(qoderPlanLabel({ planTierName: "dev@example.com" }), null);
  });

  it("reads identity from status json without treating the email as a plan", () => {
    const identity = qoderStatusIdentity(
      '{"logged_in":true,"user_type":"teams","email":"dev@example.com","account_type":"user"}',
    );
    assert.deepEqual(identity, {
      loggedIn: true,
      email: "dev@example.com",
      userType: "teams",
    });
  });

  it("prefers the cached openapi host, then the public one", () => {
    const cached = readQoderOpenApiHostsFromCache({
      entries: {
        prod: {
          endpointSets: {
            openapi: {
              selected: "https://tenant.example/ignored-path",
              candidates: ["https://center.qoder.sh", "https://openapi.qoder.sh/extra"],
            },
          },
        },
      },
    });
    assert.deepEqual(qoderOpenApiHosts({ binaryPath: "/opt/qodercli", cachedHosts: cached }), [
      "https://tenant.example",
      "https://center.qoder.sh",
      "https://openapi.qoder.sh",
    ]);
    assert.deepEqual(
      qoderOpenApiHosts({ binaryPath: "/opt/qoderclicn", cachedHosts: [] })[0],
      "https://openapi.qoder.com.cn",
    );
  });
});
