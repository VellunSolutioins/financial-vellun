-- Retenção dos eventos de login (plano 020): login e login_failed saem depois de
-- 30 dias, como as sessões. O índice serve à limpeza diária por tipo e data.
CREATE INDEX "user_security_events_type_created_at_idx" ON "user_security_events"("type", "created_at");
