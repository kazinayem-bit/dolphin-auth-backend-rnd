import nodemailer from "nodemailer";

import type { MailMessage, Mailer } from "@/mail/mailer";

export interface SmtpSettings {
    host: string;
    port: number;
    /** Both or neither. A local catcher such as MailDev needs no login. */
    user?: string;
    password?: string;
    /** Address the emails come from, for example "Dolphin <no-reply@dolphin.looop.co.jp>". */
    from: string;
}

/** The one call of nodemailer's transport that is used. Kept small so tests can replace it. */
export interface MailTransport {
    sendMail(message: { from: string; to: string; subject: string; text: string }): Promise<unknown>;
}

/**
 * Sends the emails over SMTP. Any provider that offers SMTP works (Infra's choice, open); for
 * development a local catcher with a web page (MailDev) receives them without sending anything.
 */
export class SmtpMailer implements Mailer {
    constructor(
        private readonly transport: MailTransport,
        private readonly from: string,
    ) {}

    static fromSettings(settings: SmtpSettings): SmtpMailer {
        const transport = nodemailer.createTransport({
            host: settings.host,
            port: settings.port,
            // Port 465 uses TLS at once; other ports start plain and upgrade when the server offers it.
            secure: settings.port === 465,
            auth: settings.user ? { user: settings.user, pass: settings.password ?? "" } : undefined,
        });
        return new SmtpMailer(transport, settings.from);
    }

    async send(message: MailMessage): Promise<void> {
        await this.transport.sendMail({
            from: this.from,
            to: message.to,
            subject: message.subject,
            text: message.text,
        });
    }
}
