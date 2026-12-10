import type { MailMessage } from "@/mail/mailer";

export type MailLanguage = "en" | "ja";

interface LinkMail {
    to: string;
    link: string;
    /** How long the link works, in minutes. */
    validMinutes: number;
    language: MailLanguage;
}

const duration = (minutes: number, language: MailLanguage) => {
    if (minutes % 60 === 0) {
        const hours = minutes / 60;
        return language === "ja" ? `${hours}時間` : `${hours} hour${hours === 1 ? "" : "s"}`;
    }
    return language === "ja" ? `${minutes}分` : `${minutes} minutes`;
};

/** Invitation (US-01, US-03): the user opens the link and chooses their own password. */
export function invitationMail({ to, link, validMinutes, language }: LinkMail): MailMessage {
    const valid = duration(validMinutes, language);
    return language === "ja"
        ? {
              to,
              subject: "Dolphinのパスワードを設定してください",
              text: `Dolphinにご招待します。次のリンクを開いてパスワードを設定してください。\n\n${link}\n\nこのリンクは${valid}有効で、1回のみ使用できます。`,
          }
        : {
              to,
              subject: "Set your Dolphin password",
              text: `You have been invited to Dolphin. Open this link to set your password:\n\n${link}\n\nThe link works for ${valid} and can be used once.`,
          };
}

/** Forgot password (US-06): the user opens the link and chooses a new password. */
export function passwordResetMail({ to, link, validMinutes, language }: LinkMail): MailMessage {
    const valid = duration(validMinutes, language);
    return language === "ja"
        ? {
              to,
              subject: "Dolphinのパスワードをリセット",
              text: `パスワードのリセットがリクエストされました。次のリンクを開いて新しいパスワードを設定してください。\n\n${link}\n\nこのリンクは${valid}有効で、1回のみ使用できます。心当たりがない場合は、このメールを無視してください。`,
          }
        : {
              to,
              subject: "Reset your Dolphin password",
              text: `A password reset was requested. Open this link to choose a new password:\n\n${link}\n\nThe link works for ${valid} and can be used once. If you did not ask for it, ignore this email.`,
          };
}

/** Admin unlock (US-09): one email that says the account is unlocked and carries the reset link. */
export function unlockMail({ to, link, validMinutes, language }: LinkMail): MailMessage {
    const valid = duration(validMinutes, language);
    return language === "ja"
        ? {
              to,
              subject: "Dolphinのアカウントのロックが解除されました",
              text: `管理者がアカウントのロックを解除しました。次のリンクを開いて新しいパスワードを設定してください。\n\n${link}\n\nこのリンクは${valid}有効で、1回のみ使用できます。`,
          }
        : {
              to,
              subject: "Your Dolphin account has been unlocked",
              text: `An administrator unlocked your account. Open this link to choose a new password:\n\n${link}\n\nThe link works for ${valid} and can be used once.`,
          };
}
