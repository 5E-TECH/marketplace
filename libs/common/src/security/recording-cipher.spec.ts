import { randomBytes } from 'crypto';
import {
  decryptRecording,
  encryptRecording,
  parseRecordingKey,
  recordingKeyVersion,
  sha256Hex,
} from './recording-cipher';

describe('recording-cipher (BE-52, T6)', () => {
  const key = parseRecordingKey(randomBytes(32).toString('base64'))!;
  const audio = randomBytes(2048);

  it('kalit: base64 yoki 64 hex, 32 bayt; boshqasi — null', () => {
    expect(
      parseRecordingKey(randomBytes(32).toString('hex'))?.key,
    ).toHaveLength(32);
    for (const bad of [
      '',
      undefined,
      'abc',
      randomBytes(16).toString('base64'),
    ])
      expect(parseRecordingKey(bad)).toBeNull();
  });

  it('shifrlangan fayl ochiq audio emas, har safar boshqacha; kalit va qo‘ng‘iroq bilan aynan qaytadi', () => {
    const a = encryptRecording(audio, key, '501');
    const b = encryptRecording(audio, key, '501');
    expect(a.equals(b)).toBe(false);
    expect(a.includes(audio.subarray(0, 32))).toBe(false);
    expect(recordingKeyVersion(a)).toBe(1);
    expect(sha256Hex(decryptRecording(a, key, '501'))).toBe(sha256Hex(audio));
  });

  it('boshqa kalit, boshqa qo‘ng‘iroq, buzilgan bayt yoki shakl — xato', () => {
    const payload = encryptRecording(audio, key, '501');
    const other = parseRecordingKey(randomBytes(32).toString('base64'))!;
    expect(() => decryptRecording(payload, other, '501')).toThrow();
    expect(() => decryptRecording(payload, key, '502')).toThrow();
    const broken = Buffer.from(payload);
    broken[40] ^= 1;
    expect(() => decryptRecording(broken, key, '501')).toThrow();
    expect(() => decryptRecording(audio, key, '501')).toThrow(/shakli/);
    expect(() =>
      decryptRecording(payload, { ...key, version: 2 }, '501'),
    ).toThrow(/v1/);
  });
});
