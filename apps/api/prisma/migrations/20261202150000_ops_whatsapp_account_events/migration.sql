-- Eventos da conta do WhatsApp Business (decisão do nome de exibição, qualidade
-- do número etc.) recebidos pelo webhook e mostrados no painel de operações.

-- CreateTable
CREATE TABLE "ops_whatsapp_account_events" (
    "id" TEXT NOT NULL,
    "event_id" TEXT NOT NULL,
    "field" TEXT NOT NULL,
    "waba_id" TEXT,
    "phone_number" TEXT,
    "decision" TEXT,
    "requested_name" TEXT,
    "rejection_reason" TEXT,
    "value" JSONB NOT NULL,
    "correlation_id" TEXT,
    "received_at" TIMESTAMP(3) NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ops_whatsapp_account_events_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "ops_whatsapp_account_events_event_id_key" ON "ops_whatsapp_account_events"("event_id");

-- CreateIndex
CREATE INDEX "ops_whatsapp_account_events_received_at_idx" ON "ops_whatsapp_account_events"("received_at");

-- CreateIndex
CREATE INDEX "ops_whatsapp_account_events_field_received_at_idx" ON "ops_whatsapp_account_events"("field", "received_at");
