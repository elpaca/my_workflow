/**
 * avbv.ts - AV(aid) 与 BV(bvid) 互转。
 *
 * 仿 Python bilibili-api utils/aid_bvid_transformer.py。
 * 算法：base58 编码 + 固定异或 + 位置交换。
 */

const XOR_CODE = 23442827791579n;
const MASK_CODE = 2251799813685247n; // 2^51 - 1
const MAX_AID = 1n << 51n; // 2^51
const BASE = 58n;
const BV_LEN = 12;

/** 58 字符字母表（index 0 -> 'F'）。 */
const ALPHABET = "FcwAPNKTMug3GV5Lj7EJnHpWsx4tb8haYeviqBz6rkCY12mUSQXR9DoZf";

/** BV -> AV(aid)。 */
export function bvidToAid(bvid: string): number {
  const chars = bvid.split("");
  // 交换位置 3<->9, 4<->7
  [chars[3], chars[9]] = [chars[9]!, chars[3]!];
  [chars[4], chars[7]] = [chars[7]!, chars[4]!];
  // 丢弃前 3 个字符（"BV1"），剩余 9 字符 base58 解码
  const payload = chars.slice(3);
  let tmp = 0n;
  for (const ch of payload) {
    const idx = ALPHABET.indexOf(ch);
    if (idx < 0) continue;
    tmp = tmp * BASE + BigInt(idx);
  }
  const aid = (tmp & MASK_CODE) ^ XOR_CODE;
  return Number(aid);
}

/** AV(aid) -> BV。 */
export function aidToBvid(aid: number): string {
  const chars = ["B", "V", "1", "0", "0", "0", "0", "0", "0", "0", "0", "0"];
  let tmp = (MAX_AID | BigInt(aid)) ^ XOR_CODE;
  let bvIdx = BV_LEN - 1;
  while (tmp !== 0n) {
    const ch = ALPHABET[Number(tmp % BASE)];
    if (ch === undefined) break;
    chars[bvIdx] = ch;
    tmp = tmp / BASE;
    bvIdx -= 1;
  }
  // 交换位置 3<->9, 4<->7
  [chars[3], chars[9]] = [chars[9]!, chars[3]!];
  [chars[4], chars[7]] = [chars[7]!, chars[4]!];
  return chars.join("");
}

/** 校验 bvid 格式（BV + 10 位字母数字）。 */
export function isValidBvid(s: string): boolean {
  return /^BV[a-zA-Z0-9]{10}$/.test(s);
}
