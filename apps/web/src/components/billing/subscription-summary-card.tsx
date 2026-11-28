'use client';
import { useEffect, useState } from 'react';
import Link from 'next/link';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { formatDate, getSubscription, statusMeta, type SubscriptionState } from '@/lib/billing';

/**
 * Bloco "Assinatura" de Minha Conta: status, plano e o próximo marco (fim do
 * teste ou do período). A gestão completa continua em /app/conta/assinatura.
 */
export function SubscriptionSummaryCard() {
  const [sub, setSub] = useState<SubscriptionState | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let alive = true;
    getSubscription()
      .then((s) => alive && setSub(s))
      .catch(() => alive && setFailed(true));
    return () => {
      alive = false;
    };
  }, []);

  const meta = statusMeta(sub?.status ?? null);
  const until =
    sub?.status === 'trialing' && sub.trialEndsAt
      ? `Teste até ${formatDate(sub.trialEndsAt)}`
      : sub?.currentPeriodEnd
        ? `${sub.cancelAtPeriodEnd ? 'Acesso até' : 'Renova em'} ${formatDate(sub.currentPeriodEnd)}`
        : null;

  return (
    <Card>
      <CardHeader className="flex flex-row items-center justify-between gap-3 space-y-0">
        <CardTitle className="text-base">Assinatura</CardTitle>
        {sub && <Badge variant={meta.variant}>{meta.label}</Badge>}
      </CardHeader>
      <CardContent className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0 text-sm">
          {failed ? (
            <p className="text-muted-foreground">Não foi possível carregar a assinatura agora.</p>
          ) : !sub ? (
            <p className="text-muted-foreground">Carregando...</p>
          ) : (
            <>
              <p className="font-medium">{sub.plan?.name ?? 'Nenhum plano ativo'}</p>
              {until && <p className="text-muted-foreground">{until}</p>}
            </>
          )}
        </div>
        <Button asChild variant="outline">
          <Link href="/app/conta/assinatura">Gerenciar assinatura</Link>
        </Button>
      </CardContent>
    </Card>
  );
}
