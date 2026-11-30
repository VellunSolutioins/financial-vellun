-- "Manter conectado" (plano 020, Fase 3). As sessões que já existem eram todas
-- de 7/30 dias: viram persistentes, e ninguém é desconectado no deploy.
ALTER TABLE "user_sessions" ADD COLUMN "persistent" BOOLEAN NOT NULL DEFAULT true;
