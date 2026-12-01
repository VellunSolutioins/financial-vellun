/**
 * `globalSetup` do Jest: os testes rodam em UTC, como a API em produção e o CI.
 *
 * Numa máquina em São Paulo, código que usa o fuso do servidor (`new Date()`
 * com `getMonth()` etc.) passava localmente e só falhava no CI, entre 21h e
 * meia-noite. Precisa ser aqui, antes dos workers subirem: dentro de um teste,
 * o Jest entrega uma cópia de `process.env`, e mudar `TZ` ali não tem efeito.
 */
export default function setTimezone(): void {
  process.env.TZ = 'UTC';
}
