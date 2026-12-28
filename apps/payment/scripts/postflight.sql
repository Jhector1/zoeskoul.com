\set ON_ERROR_STOP on
BEGIN READ ONLY;
SELECT domain,owner,environment FROM "PaymentAuthority";
SELECT count(*) AS invalid_owner FROM "PaymentConnection" c
 LEFT JOIN "User" u ON u.id=c."ownerId" WHERE u.id IS NULL;
SELECT count(*) AS missing_credential FROM "PaymentConnection" c LEFT JOIN "PaymentCredential" v
 ON c.id=v."connectionId" WHERE c.status='active' AND c.provider IN ('square','moncash') AND v."connectionId" IS NULL;
SELECT count(*) AS bad_refs FROM "MerchantPayment" p LEFT JOIN "CommerceOrder" o ON o.id=p."orderId"
 JOIN "PaymentConnection" c ON c.id=p."connectionId"
 WHERE o.id IS NULL OR o."storeId"<>p."storeId" OR o."paymentProviderRef" IS DISTINCT FROM p.id OR
 p.environment<>c.environment OR p."amountMinor"<>o."totalMinor" OR p.currency<>o.currency OR
 o."paymentEnvironment" IS DISTINCT FROM p.environment OR o."paymentProvider" IS DISTINCT FROM 'payment';
SELECT count(*) AS missing_outcomes FROM "MerchantPayment" p WHERE p.version>0 AND NOT EXISTS(
 SELECT FROM "PaymentOutbox" e WHERE e.id=p.id||'_'||p.version AND e.state=p.state);
SELECT count(*) AS over_refunds FROM "MerchantPayment" p WHERE p."amountMinor"<(
 SELECT sum("amountMinor") FROM "MerchantRefund" r WHERE r."paymentId"=p.id AND r.status NOT IN ('FAILED','CANCELED'));
SELECT status,count(*) FROM "PaymentReceipt" GROUP BY status;
SELECT state,count(*) FROM "MerchantPayment" GROUP BY state;
SELECT status,count(*) FROM "MerchantRefund" GROUP BY status;
COMMIT;
