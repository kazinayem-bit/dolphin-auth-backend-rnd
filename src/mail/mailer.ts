/** One email. Plain text only for now. */
export interface MailMessage {
    to: string;
    subject: string;
    text: string;
}

/**
 * Sends the emails of the authentication flows. Dolphin sends all of them itself
 * (invitation, reset, unlock); Auth0 sends none. The real mail service is not chosen
 * yet (plan doc, Infra question), so only the fake one below exists.
 */
export interface Mailer {
    send(message: MailMessage): Promise<void>;
}

/**
 * Fake mailer for development and tests: keeps every message in `sent` and writes it to
 * the log, so the link can be copied from there.
 */
export class FakeMailer implements Mailer {
    readonly sent: MailMessage[] = [];

    constructor(private readonly log: (line: string) => void = console.log) {}

    async send(message: MailMessage): Promise<void> {
        this.sent.push(message);
        this.log(
            `[fake mailer] to: ${message.to} | subject: ${message.subject}\n${message.text}`,
        );
    }
}
