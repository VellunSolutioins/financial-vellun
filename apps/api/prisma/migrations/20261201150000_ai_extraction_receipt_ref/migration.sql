-- Comprovante de origem da extração (plano 021, Fase 3): o agente avisa quando o
-- mesmo comprovante chega de novo. Coluna opcional; o índice serve à busca por
-- usuário e referência.
ALTER TABLE "ai_extracted_transactions" ADD COLUMN "receipt_ref" TEXT;

CREATE INDEX "ai_extracted_transactions_user_id_receipt_ref_idx" ON "ai_extracted_transactions"("user_id", "receipt_ref");
