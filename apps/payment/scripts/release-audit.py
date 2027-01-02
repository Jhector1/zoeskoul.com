"""Offline source ownership inventory. Exit nonzero while structural blockers remain.
A clean scan still requires a human review of transitive and external callers.
"""
from pathlib import Path
import re
import subprocess

root = Path(__file__).resolve().parents[3]
paths = subprocess.check_output(["git","ls-files","-z","apps","packages","scripts"],cwd=root).decode().split("\0")
writer = re.compile(r"\bnew Stripe\(|\.(?:refunds|paymentIntents|checkout\.sessions|subscriptions|subscriptionSchedules)\.(?:create|update|cancel|expire|release)\(|\.(?:merchantPayment|merchantRefund|paymentCredential|stripeEvent|platformBuilderUpgradeCommand|zoeBuildAiCreditCheckoutAttempt|subscription)\.(?:upsert|create|createMany|update|updateMany|delete)\(")
route = re.compile(r"""from ["'][^"']*/(?:web|zoebuild)/src/app/api/[^"']+/route["']""")
opt_in = re.compile(r"if\s*\(\s*!?process\.env\.PAYMENT_(?:STORE_)?DELEGATION\s*\)")
# Historical operator tools stay out of application images. The shared repository
# implements the same upgrade journal as Payments. Every new match needs review.
reviewed = {
    # Mail entitlement acceptance uses a guarded disposable loopback database.
    "apps/payment/acceptance/mailResources.ts",
    "apps/web/scripts/billing-acceptance/preflight.ts",
    "apps/web/scripts/zoebuild-v12k11e-stripe-evidence.mjs",
    "packages/platform-server/src/billing/platformBuilderUpgradeCommand.ts",
}
issues = []
for name in sorted(paths):
    if not name.endswith((".ts",".tsx",".mjs",".js")) or re.search(r"(\.test\.|\.spec\.|/tests/|/__tests__/|/fixtures/|\.generated\.)",name):
        continue
    data = (root / name).read_text()
    if name.startswith(("apps/payment/src/","apps/payment/canonical/")):
        for match in route.finditer(data):
            issues.append(("product handler",name,match.group()))
    if name.startswith(("apps/web/","apps/zoebuild/","packages/platform-server/src/payment/")) and opt_in.search(data):
        issues.append(("flag branch",name,""))
    if writer.search(data):
        if not name.startswith(("apps/payment/src/", "apps/payment/canonical/")) and name not in reviewed:
            issues.append(("unreviewed financial writer", name, ""))
        print("REVIEW",name)
for path in ("apps/payment/src/worker.ts","apps/payment/src/security.ts","packages/platform-server/src/payment/transport.ts","apps/zoebuild/src/lib/commerce/paymentService.ts"):
    if not re.search(r"\b(withAuthority|paymentWork)\(",(root/path).read_text()):
        issues.append(("admission unverified",path,""))
for reason,path,detail in issues:
    print("BLOCK",reason,path,detail)
print("Structural findings",len(issues))
raise SystemExit(1 if issues else 0)
