/** The customer's feedback page on the website (the token is the permission). Pure. */
export const feedbackUrl = (website: string, token: string) => `${website.replace(/\/$/, '')}/feedback/${token}`;
