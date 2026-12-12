import type { Metadata } from 'next';
import { BILLING_POLICY, CONTACT_EMAIL, formatDays } from '@financial-vellun/shared';
import { COMPANY } from '@/components/marketing/company-info';
import { LegalPage, type LegalSection } from '@/components/marketing/legal-page';

export const metadata: Metadata = {
  title: 'Política de Privacidade — Zeloo',
  description:
    'Como o Zeloo coleta, usa, compartilha, guarda e protege os seus dados, e como exercer os seus direitos.',
};

const SECTIONS: LegalSection[] = [
  {
    title: 'Quem é o responsável pelos seus dados',
    paragraphs: [
      `O responsável (controlador) pelos seus dados é ${COMPANY.legalName}, CNPJ ${COMPANY.cnpj}, que opera o Zeloo. Endereço: ${COMPANY.address}.`,
      `O encarregado pela proteção de dados é Bruno Eduardo Faboci, que atende pelo e-mail ${CONTACT_EMAIL}.`,
    ],
  },
  {
    title: 'Coleta de informações',
    paragraphs: [
      'Coletamos os dados que você informa ao criar e usar a sua conta: nome, e-mail, celular, endereço e CPF ou CNPJ.',
      'Também tratamos as informações financeiras que você registra, como contas, cartões, categorias e lançamentos, e as mensagens que você envia ao nosso WhatsApp para registrá-los, em texto, áudio ou imagem de comprovante.',
      'Ao contratar um plano, tratamos os dados da assinatura e dos pagamentos. O número do seu cartão é digitado na página segura do Asaas e não chega aos nossos servidores: guardamos apenas o status e o valor das cobranças.',
      'Por segurança, registramos também dados de acesso à conta, como o endereço IP e o navegador usados em cada login.',
    ],
  },
  {
    title: 'Para que usamos e em que base legal',
    paragraphs: [
      'Cada uso dos seus dados tem um motivo e uma base legal prevista na Lei Geral de Proteção de Dados (LGPD):',
    ],
    items: [
      'Criar e manter a sua conta, registrar os lançamentos a partir das suas mensagens, exibir o seu painel e falar com você sobre a conta: execução do contrato que você aceita ao se cadastrar.',
      'Cobrar a assinatura, confirmar pagamentos e fazer reembolsos: execução do contrato.',
      'Guardar os registros de cobrança e os documentos fiscais: cumprimento de obrigação legal.',
      'Proteger a conta e o serviço contra fraude e uso indevido, com os registros de acesso: legítimo interesse, e obrigação legal quando a lei exige guardar esses registros.',
      'Nos defender em disputas, se houver: exercício regular de direitos.',
    ],
  },
  {
    title: 'Mensagens, comprovantes e inteligência artificial',
    paragraphs: [
      'As mensagens enviadas pelo WhatsApp são interpretadas de forma automatizada para identificar o valor, a data, a categoria e a conta de cada lançamento. O resultado pode ter erros: confira e corrija no aplicativo.',
      'Um comprovante pode conter dados de outras pessoas, como o nome de quem pagou ou recebeu. Lemos o comprovante só para criar o lançamento, mascaramos nomes e documentos de terceiros e removemos esses dados depois de 90 dias. Envie apenas comprovantes que você tem o direito de compartilhar.',
      `Você pode pedir a revisão de qualquer lançamento ou decisão que tenha sido tomada de forma automatizada. Escreva para ${CONTACT_EMAIL}.`,
    ],
  },
  {
    title: 'Compartilhamento de dados',
    paragraphs: [
      'Não vendemos dados pessoais. O compartilhamento ocorre apenas quando necessário para a execução do serviço, com os prestadores que nos ajudam a operá-lo:',
    ],
    items: [
      'Meta (WhatsApp): recebe e entrega as mensagens, e por isso conhece o seu número e o texto trocado.',
      'OpenAI: serviço de inteligência artificial que interpreta as mensagens. Recebe o texto, e não o seu e-mail, CPF ou CNPJ nem o seu endereço.',
      'Asaas: processa os pagamentos da assinatura. Recebe nome, e-mail, CPF ou CNPJ, celular e endereço para emitir a cobrança.',
      'Resend: envia os e-mails da conta, como o link de redefinição de senha e os avisos de segurança.',
      'Railway: hospedagem da aplicação e do banco de dados.',
      'Grafana Cloud: monitoramento. Recebe registros técnicos, com o telefone codificado e sem o conteúdo das mensagens.',
    ],
  },
  {
    title: 'Dados fora do Brasil',
    paragraphs: [
      'Alguns desses prestadores podem tratar dados em outros países. Nesses casos, contamos com as garantias contratuais exigidas pela LGPD para a transferência internacional, e só enviamos o necessário para o serviço funcionar.',
      'Também podemos compartilhar dados para cumprir a lei ou uma ordem de autoridade, ou para proteger direitos.',
    ],
  },
  {
    title: 'Por quanto tempo guardamos',
    paragraphs: ['Cada tipo de dado tem o seu prazo:'],
    items: [
      'Texto das mensagens do WhatsApp e do que originou cada lançamento: 90 dias. Depois o texto é apagado e o lançamento continua na sua conta.',
      'Dados lidos de comprovantes: 90 dias.',
      'Registros de login (IP e navegador): 30 dias depois de a sessão terminar.',
      'Lançamentos, contas, cartões e categorias: enquanto a sua conta existir.',
      'Registros de cobrança e documentos fiscais: pelo prazo que a lei exige, mesmo depois de a conta ser excluída.',
    ],
  },
  {
    title: 'Segurança',
    paragraphs: [
      'Adotamos medidas técnicas e organizacionais para proteger os dados contra acesso não autorizado, perda ou alteração indevida. A sua senha não é armazenada em formato legível, e você é avisado por e-mail quando ela ou o seu e-mail são alterados.',
      'Se ocorrer um incidente de segurança que possa causar risco ou dano relevante, comunicaremos a Autoridade Nacional de Proteção de Dados (ANPD) e os titulares afetados, nos prazos da regulamentação.',
    ],
  },
  {
    title: 'Direitos do titular',
    paragraphs: ['A LGPD garante a você, a qualquer momento e sem custo, o direito de:'],
    items: [
      'confirmar que tratamos os seus dados e ter acesso a eles;',
      'corrigir dados incompletos ou desatualizados;',
      'pedir a anonimização, o bloqueio ou a exclusão de dados desnecessários ou tratados fora da lei;',
      'receber os seus dados em formato que permita levá-los a outro serviço (portabilidade);',
      'saber com quem compartilhamos os seus dados;',
      'se opor a um tratamento e pedir a revisão de uma decisão automatizada;',
      'reclamar à ANPD.',
    ],
  },
  {
    title: 'Como exercer os seus direitos',
    paragraphs: [
      `Escreva para ${CONTACT_EMAIL}, a partir do e-mail cadastrado na sua conta, dizendo o que você quer. Respondemos em até ${formatDays(BILLING_POLICY.privacyResponseDays)}.`,
      'Dentro do aplicativo, em Minha Conta, você corrige os dados cadastrais, baixa uma cópia dos seus dados e exclui a conta, na área "Privacidade e dados". Por e-mail, atendemos quem não consegue entrar.',
      `Quando a conta é excluída, apagamos os seus dados, exceto os que a lei nos obriga a manter: os registros de cobrança, que ficam sem o seu nome, e-mail, documento e telefone, e os documentos fiscais. O seu cadastro no processador de pagamentos também é apagado; se você pagou nos últimos ${formatDays(BILLING_POLICY.refundWindowDays)}, isso acontece alguns dias depois, para ainda dar tempo de um reembolso. Avisamos por e-mail o que foi feito.`,
    ],
  },
  {
    title: 'Alterações desta política',
    paragraphs: [
      'Podemos atualizar esta política. A versão vigente é sempre a publicada nesta página, com a data da última atualização no topo. Mudanças relevantes serão avisadas por e-mail ou no aplicativo.',
    ],
  },
  {
    title: 'Contato',
    paragraphs: [
      `Para dúvidas sobre privacidade, fale com o encarregado pelo e-mail ${CONTACT_EMAIL} ou pelo telefone ${COMPANY.phone}.`,
    ],
  },
];

export default function PrivacidadePage() {
  return (
    <LegalPage
      title="Política de Privacidade"
      updatedAt="12 de dezembro de 2026"
      sections={SECTIONS}
    />
  );
}
