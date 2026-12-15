-- Uma única trava contra estorno em dobro, para o /ops e para o cliente.
ALTER TABLE "payments" ADD COLUMN "refund_requested_at" TIMESTAMP(3),
  ADD COLUMN "refund_confirmed_at" TIMESTAMP(3);

-- Pedidos já feitos pelo /ops, antes desta coluna existir.
UPDATE "payments" AS p
SET "refund_requested_at" = a."requested_at",
    "refund_confirmed_at" = a."requested_at"
FROM (
  SELECT "target_id", MIN("created_at") AS "requested_at"
  FROM "ops_audit_log"
  WHERE "action" = 'ops.payment.refunded' AND "target_type" = 'payment' AND "result" = 'success'
  GROUP BY "target_id"
) AS a
WHERE p."id" = a."target_id";
