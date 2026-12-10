import { describe, expect, it, vi } from "vitest";

import { onCustomDomain } from "@/mail/linkHost";
import { FakeMailer } from "@/mail/mailer";
import { invitationMail, passwordResetMail, unlockMail } from "@/mail/templates";

describe("onCustomDomain", () => {
    it("moves the link to the custom domain and keeps the path and the ticket", () => {
        expect(
            onCustomDomain("https://tenant.jp.auth0.com/u/reset-verify?ticket=abc#", "auth.example.com"),
        ).toMatch(/^https:\/\/auth\.example\.com\/u\/reset-verify\?ticket=abc#?$/);
    });

    it("leaves the link as it is without a custom domain", () => {
        const link = "https://tenant.jp.auth0.com/u/reset-verify?ticket=abc#";
        expect(onCustomDomain(link, undefined)).toBe(link);
    });
});

describe("email templates", () => {
    const base = { to: "user@example.com", link: "https://auth.example.com/x?ticket=abc" };

    it("put the link, the lifetime and the recipient in every email, in English", () => {
        const mails = [
            invitationMail({ ...base, validMinutes: 1440, language: "en" }),
            passwordResetMail({ ...base, validMinutes: 30, language: "en" }),
            unlockMail({ ...base, validMinutes: 30, language: "en" }),
        ];
        for (const mail of mails) {
            expect(mail.to).toBe("user@example.com");
            expect(mail.text).toContain(base.link);
        }
        expect(mails[0]?.text).toContain("24 hours");
        expect(mails[1]?.text).toContain("30 minutes");
        expect(mails[2]?.subject).toContain("unlocked");
    });

    it("are available in Japanese with the same link and lifetime", () => {
        const invitation = invitationMail({ ...base, validMinutes: 1440, language: "ja" });
        const reset = passwordResetMail({ ...base, validMinutes: 30, language: "ja" });
        expect(invitation.text).toContain(base.link);
        expect(invitation.text).toContain("24時間");
        expect(reset.text).toContain("30分");
        expect(reset.subject).not.toBe(
            passwordResetMail({ ...base, validMinutes: 30, language: "en" }).subject,
        );
    });

    it("say one hour in the singular", () => {
        expect(invitationMail({ ...base, validMinutes: 60, language: "en" }).text).toContain("for 1 hour and");
    });
});

describe("FakeMailer", () => {
    it("keeps each message and writes it to the log", async () => {
        const log = vi.fn();
        const mailer = new FakeMailer(log);
        await mailer.send({ to: "a@example.com", subject: "Hi", text: "Body with a link" });
        expect(mailer.sent).toEqual([{ to: "a@example.com", subject: "Hi", text: "Body with a link" }]);
        expect(log).toHaveBeenCalledWith(expect.stringContaining("a@example.com"));
        expect(log).toHaveBeenCalledWith(expect.stringContaining("Body with a link"));
    });
});
