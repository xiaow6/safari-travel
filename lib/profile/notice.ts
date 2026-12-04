/**
 * Privacy notice shown before protected profile fields are stored.
 *
 * TO BE REVIEWED BY COUNSEL. This wording is a placeholder written by the
 * engineering team so the consent mechanism can be built and tested. It is
 * not legal advice and has not been checked against POPIA or any other law.
 * Change `version` whenever the text changes: people who accepted an older
 * version are asked again before new protected values are stored.
 */
export const PROFILE_NOTICE = {
  version: "2026-12-draft-1",
  reviewStatus: "draft: to be reviewed by counsel" as const,
  text: [
    "DRAFT NOTICE – TO BE REVIEWED BY COUNSEL.",
    "Your organisation uses Safiri to arrange business travel. To book travel for you, Safiri stores the travel-document details, date of birth and emergency contact you enter here.",
    "These details are encrypted when stored. They are used to make the bookings your organisation asks for, and are shown in full only to you. Administrators can see whether your profile is complete, not your document number.",
    "Every time someone other than you reads these details, and every change, is recorded.",
    "You can erase these details at any time from your profile. Bookings that already used them are not changed.",
  ].join("\n\n"),
};
