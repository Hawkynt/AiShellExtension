// CRX3 container, re-implemented from Chromium's components/crx_file/crx3.proto and crx_verifier.cc
// (BSD-3-Clause). Layout: "Cr24" | u32le 3 | u32le header size | CrxFileHeader (protobuf) | ZIP archive.
//   CrxFileHeader   { repeated AsymmetricKeyProof sha256_with_rsa = 2; ...; bytes signed_header_data = 10000; }
//   AsymmetricKeyProof { bytes public_key = 1; bytes signature = 2; }
//   SignedData      { bytes crx_id = 1; }   crx_id = SHA-256(SPKI public key)[0..16]
// The RSA PKCS#1 v1.5 SHA-256 signature covers "CRX3 SignedData\0" | u32le len(signed_header_data) |
// signed_header_data | archive.
import crypto from 'node:crypto';

const MAGIC = Buffer.from('Cr24');
const SIGN_CONTEXT = Buffer.from('CRX3 SignedData\x00', 'latin1');

function varint(n) {
  const out = [];
  while (n > 0x7f) { out.push((n & 0x7f) | 0x80); n >>>= 7; }
  out.push(n);
  return Buffer.from(out);
}
const field = (num, bytes) => Buffer.concat([varint((num << 3) | 2), varint(bytes.length), bytes]);

function readFields(buf) {
  const fields = [];
  let i = 0;
  const readVarint = () => {
    let n = 0, shift = 0, b;
    do { b = buf[i++]; n += (b & 0x7f) * 2 ** shift; shift += 7; } while (b & 0x80);
    return n;
  };
  while (i < buf.length) {
    const key = readVarint();
    if ((key & 7) !== 2) throw new Error('crx3: unexpected wire type');
    const len = readVarint();
    fields.push({ num: Math.floor(key / 8), bytes: buf.subarray(i, i + len) });
    i += len;
  }
  return fields;
}

const u32 = (n) => { const b = Buffer.alloc(4); b.writeUInt32LE(n); return b; };

/** Chromium's extension id: the 16-byte crx id in hex, digits 0-f written as a-p. */
export function extensionId(crxId) {
  return [...Buffer.from(crxId).toString('hex')].map((c) => String.fromCharCode(97 + parseInt(c, 16))).join('');
}

export function packCrx3(archive, privateKey) {
  const spki = crypto.createPublicKey(privateKey).export({ type: 'spki', format: 'der' });
  const crxId = crypto.createHash('sha256').update(spki).digest().subarray(0, 16);
  const signedData = field(1, crxId);
  const signature = crypto.sign('sha256', Buffer.concat([SIGN_CONTEXT, u32(signedData.length), signedData, archive]), privateKey);
  const header = Buffer.concat([field(2, Buffer.concat([field(1, spki), field(2, signature)])), field(10000, signedData)]);
  return Buffer.concat([MAGIC, u32(3), u32(header.length), header, archive]);
}

/** Splits a CRX3 file and verifies its RSA proof against the declared crx id. */
export function parseCrx3(crx) {
  if (!crx.subarray(0, 4).equals(MAGIC) || crx.readUInt32LE(4) !== 3) throw new Error('not a CRX3 file');
  const headerSize = crx.readUInt32LE(8);
  const header = crx.subarray(12, 12 + headerSize);
  const archive = crx.subarray(12 + headerSize);
  const fields = readFields(header);
  const signedData = fields.find((f) => f.num === 10000)?.bytes;
  const crxId = readFields(signedData).find((f) => f.num === 1).bytes;
  let verified = false;
  for (const proof of fields.filter((f) => f.num === 2)) {
    const p = readFields(proof.bytes);
    const spki = p.find((f) => f.num === 1).bytes;
    const sig = p.find((f) => f.num === 2).bytes;
    const key = crypto.createPublicKey({ key: spki, format: 'der', type: 'spki' });
    const ownId = crypto.createHash('sha256').update(spki).digest().subarray(0, 16);
    if (ownId.equals(crxId) && crypto.verify('sha256', Buffer.concat([SIGN_CONTEXT, u32(signedData.length), signedData, archive]), key, sig)) verified = true;
  }
  return { id: extensionId(crxId), archive: Buffer.from(archive), verified };
}
