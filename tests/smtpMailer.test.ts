import { describe, expect, it, vi } from "vitest";

import { SmtpMailer } from "@/mail/smtpMailer";

describe("SmtpMailer", () => {
    it("sends the message from the configured address", async () => {
        const transport = { sendMail: vi.fn().mockResolvedValue({}) };
        const mailer = new SmtpMailer(transport, "Dolphin <no-reply@example.com>");
        await mailer.send({ to: "user@example.com", subject: "Hi", text: "Body" });
        expect(transport.sendMail).toHaveBeenCalledWith({
            from: "Dolphin <no-reply@example.com>",
            to: "user@example.com",
            subject: "Hi",
            text: "Body",
        });
    });

    it("lets a failure reach the caller", async () => {
        const transport = { sendMail: vi.fn().mockRejectedValue(new Error("SMTP down")) };
        const mailer = new SmtpMailer(transport, "no-reply@example.com");
        await expect(mailer.send({ to: "a@example.com", subject: "s", text: "t" })).rejects.toThrow("SMTP down");
    });
});
