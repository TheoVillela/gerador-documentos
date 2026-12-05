import type { EmailMessage, Mailer } from '../../../src/domain/ports';

/** Mailer falso: guarda as mensagens e pode falhar ou demorar sob comando. */
export class FakeMailer implements Mailer {
  readonly sent: EmailMessage[] = [];
  /** Quando definido, `send` rejeita com este erro (depois de registrar a tentativa). */
  failWith: Error | null = null;
  /** Roda antes de cada envio (para encaixar uma corrida ou uma espera). */
  beforeSend: (() => Promise<void>) | null = null;
  attempts = 0;

  async send(message: EmailMessage): Promise<void> {
    this.attempts++;
    if (this.beforeSend) await this.beforeSend();
    if (this.failWith) throw this.failWith;
    this.sent.push(structuredClone(message));
  }

  /** A única mensagem enviada (falha o teste se não houver exatamente uma). */
  only(): EmailMessage {
    const [message, ...rest] = this.sent;
    if (!message || rest.length > 0) {
      throw new Error(`esperava 1 e-mail, foram ${this.sent.length}`);
    }
    return message;
  }
}

/** Token do link do e-mail (o que vem depois de `/pedido/#`). */
export function tokenFromMessage(message: EmailMessage): string {
  const match = /\/pedido\/#([A-Za-z0-9_-]{43})/.exec(message.text);
  if (!match?.[1]) throw new Error('link do pedido não encontrado no e-mail');
  return match[1];
}
