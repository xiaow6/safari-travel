/**
 * Re-encrypt every protected profile value that is not under the current
 * SAFIRI_DATA_KEY (after a rotation: old key in SAFIRI_DATA_KEYS_PREVIOUS).
 * Call inside db.tx. Values that cannot be decrypted are left untouched and
 * counted, never dropped.
 */
import { appendAudit, db } from "../db/store";
import { currentDataKey, decryptField, DecryptError, encryptField, envelopeKeyId } from "./crypto";

export function reencryptProfiles(): { reencrypted: number; current: number; unreadable: number; keyId: string } {
  const key = currentDataKey();
  if (!key || key.development) throw new Error("Set SAFIRI_DATA_KEY (and the old key in SAFIRI_DATA_KEYS_PREVIOUS) before re-encrypting.");
  const counts = { reencrypted: 0, current: 0, unreadable: 0, keyId: key.id };
  for (const user of db.state.users) {
    const profile = user.profile;
    if (!profile) continue;
    const slots: Array<[string, () => string | undefined, (value: string) => void]> = [
      ["document.number", () => profile.document?.numberEnc, (value) => { profile.document!.numberEnc = value; user.passportEnc = value; }],
      ["dateOfBirth", () => profile.dateOfBirthEnc, (value) => { profile.dateOfBirthEnc = value; }],
      ["emergencyContact", () => profile.emergencyContactEnc, (value) => { profile.emergencyContactEnc = value; }],
    ];
    let changed = 0;
    for (const [field, read, write] of slots) {
      const envelope = read();
      if (!envelope) continue;
      if (envelopeKeyId(envelope) === key.id) { counts.current += 1; continue; }
      try {
        write(encryptField(user.id, field, decryptField(user.id, field, envelope)));
        counts.reencrypted += 1;
        changed += 1;
      } catch (error) {
        if (!(error instanceof DecryptError)) throw error;
        counts.unreadable += 1;
      }
    }
    if (changed) {
      appendAudit({ orgId: user.orgId, actorId: "SYSTEM", actorKind: "system", action: "profile:reencrypt", subjectKind: "user", subjectId: user.id, payload: { keyId: key.id, values: changed } });
    }
  }
  return counts;
}
