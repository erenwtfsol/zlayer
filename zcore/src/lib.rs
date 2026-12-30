//! Minimal Zcash primitives for Mailslot, compiled to a dependency-free WASM ABI.
//!
//! Every operation is a thin wrapper over the reference `orchard` and
//! `zcash_address` crates. Nothing here can spend: no function accepts or
//! produces a spending key.

use orchard::{
    keys::{FullViewingKey, IncomingViewingKey, PreparedIncomingViewingKey, Scope},
    note::{ExtractedNoteCommitment, Nullifier},
    note_encryption::{CompactAction, IronwoodDomain, OrchardDomain},
    Address as OrchardAddress,
};
use zcash_address::{
    unified::{self, Container, Encoding, Fvk, Ivk, Receiver, Revision, Uitem},
    ConversionError, TryFromAddress, ZcashAddress,
};
use zcash_note_encryption::{batch, EphemeralKeyBytes};
use zcash_protocol::consensus::NetworkType;

/// pool tag (1) | nullifier (32) | cmx (32) | epk (32) | ciphertext (52)
pub const RECORD: usize = 149;

fn hex(b: &[u8]) -> String {
    b.iter().map(|x| format!("{x:02x}")).collect()
}
fn unhex<const N: usize>(s: &str) -> Result<[u8; N], String> {
    let b = s.as_bytes();
    if b.len() != N * 2 || !b.iter().all(u8::is_ascii_hexdigit) {
        return Err("bad hex".into());
    }
    let mut out = [0u8; N];
    for (i, o) in out.iter_mut().enumerate() {
        *o = u8::from_str_radix(&s[i * 2..i * 2 + 2], 16).map_err(|e| e.to_string())?;
    }
    Ok(out)
}
fn net_name(n: NetworkType) -> Result<&'static str, String> {
    match n {
        NetworkType::Main => Ok("main"),
        NetworkType::Test => Ok("test"),
        NetworkType::Regtest => Err("Regtest addresses are not supported".into()),
    }
}

enum Parsed {
    Sapling(NetworkType),
    Unified(NetworkType, unified::Address),
    Transparent,
}
impl TryFromAddress for Parsed {
    type Error = ();
    fn try_from_sapling(n: NetworkType, _: [u8; 43]) -> Result<Self, ConversionError<()>> {
        Ok(Parsed::Sapling(n))
    }
    fn try_from_unified(n: NetworkType, a: unified::Address) -> Result<Self, ConversionError<()>> {
        Ok(Parsed::Unified(n, a))
    }
    fn try_from_transparent_p2pkh(_: NetworkType, _: [u8; 20]) -> Result<Self, ConversionError<()>> {
        Ok(Parsed::Transparent)
    }
    fn try_from_transparent_p2sh(_: NetworkType, _: [u8; 20]) -> Result<Self, ConversionError<()>> {
        Ok(Parsed::Transparent)
    }
    fn try_from_tex(_: NetworkType, _: [u8; 20]) -> Result<Self, ConversionError<()>> {
        Ok(Parsed::Transparent)
    }
}

const PUBLIC_ADDR: &str =
    "That is a transparent address, so settlement would be public. Use a shielded address (u1… or zs1…).";

/// Validates an address and re-encodes it with shielded receivers only, so no
/// sender or settlement service can fall back to a transparent receiver.
pub fn address(input: &str) -> Result<String, String> {
    let s = input.trim();
    let parsed: Parsed = ZcashAddress::try_from_encoded(s)
        .map_err(|_| "Not a valid Zcash address".to_string())?
        .convert()
        .map_err(|_| "Unsupported Zcash address type".to_string())?;
    match parsed {
        Parsed::Transparent => Err(PUBLIC_ADDR.into()),
        Parsed::Sapling(n) => Ok(format!(
            r#"{{"network":"{}","kind":"sapling","orchard":false,"transparentRemoved":false,"address":"{s}"}}"#,
            net_name(n)?
        )),
        Parsed::Unified(n, ua) => {
            let net = net_name(n)?;
            let mut keep = vec![];
            let (mut orchard, mut transparent) = (false, false);
            for r in ua.items() {
                match r {
                    Receiver::Orchard(raw) => {
                        if bool::from(OrchardAddress::from_raw_address_bytes(&raw).is_none()) {
                            return Err("The address contains an invalid Orchard receiver".into());
                        }
                        orchard = true;
                        keep.push(Uitem::Data(Receiver::Orchard(raw)));
                    }
                    Receiver::Sapling(raw) => keep.push(Uitem::Data(Receiver::Sapling(raw))),
                    _ => transparent = true,
                }
            }
            if keep.is_empty() {
                return Err(PUBLIC_ADDR.into());
            }
            let clean = unified::Address::try_from_items(Revision::R0, keep)
                .map_err(|e| e.to_string())?
                .encode(&n);
            Ok(format!(
                r#"{{"network":"{net}","kind":"unified","orchard":{orchard},"transparentRemoved":{transparent},"address":"{clean}"}}"#
            ))
        }
    }
}

fn parse_ivk(key: &str) -> Result<(NetworkType, IncomingViewingKey), String> {
    let key = key.trim();
    let bad = || "The viewing key contains an invalid Orchard component".to_string();
    if let Ok((net, _, uivk)) = unified::Uivk::decode(key) {
        for i in uivk.items() {
            if let Ivk::Orchard(b) = i {
                return Option::from(IncomingViewingKey::from_bytes(&b)).map(|k| (net, k)).ok_or_else(bad);
            }
        }
        return Err("This viewing key has no Orchard component".into());
    }
    if let Ok((net, _, ufvk)) = unified::Ufvk::decode(key) {
        for i in ufvk.items() {
            if let Fvk::Orchard(b) = i {
                return FullViewingKey::from_bytes(&b)
                    .map(|f| (net, f.to_ivk(Scope::External)))
                    .ok_or_else(bad);
            }
        }
        return Err("This viewing key has no Orchard component".into());
    }
    Err("Not a valid unified viewing key (uivk1… or uview1…)".into())
}

/// Reduces any unified viewing key to its external Orchard incoming key, and
/// checks that the key controls `addr`. Runs in the merchant's browser, so a
/// full viewing key never has to leave it.
pub fn narrow_key(key: &str, addr: &str) -> Result<String, String> {
    let (net, ivk) = parse_ivk(key)?;
    let name = net_name(net)?;
    let (anet, ua) = match ZcashAddress::try_from_encoded(addr.trim())
        .map_err(|_| "Not a valid Zcash address".to_string())?
        .convert::<Parsed>()
    {
        Ok(Parsed::Unified(n, ua)) => (n, ua),
        _ => return Err("Automatic detection needs a unified address (u1…)".into()),
    };
    let ours = anet == net
        && ua.items().iter().any(|r| match r {
            Receiver::Orchard(raw) => {
                Option::<OrchardAddress>::from(OrchardAddress::from_raw_address_bytes(raw))
                    .is_some_and(|a| ivk.diversifier_index(&a).is_some())
            }
            _ => false,
        });
    if !ours {
        return Err("This viewing key does not belong to that address".into());
    }
    let uivk = unified::Uivk::try_from_items(Revision::R0, vec![Uitem::Data(Ivk::Orchard(ivk.to_bytes()))])
        .map_err(|e| e.to_string())?
        .encode(&net);
    Ok(format!(r#"{{"network":"{name}","uivk":"{uivk}"}}"#))
}

/// Derives the one-time Orchard address at an 11-byte diversifier index.
pub fn derive(uivk: &str, index_hex: &str) -> Result<String, String> {
    let (net, ivk) = parse_ivk(uivk)?;
    let idx: [u8; 11] = unhex(index_hex)?;
    let raw = ivk.address_at(zip32::DiversifierIndex::from(idx)).to_raw_address_bytes();
    let ua = unified::Address::try_from_items(Revision::R0, vec![Uitem::Data(Receiver::Orchard(raw))])
        .map_err(|e| e.to_string())?
        .encode(&net);
    Ok(format!(r#"{{"network":"{}","address":"{ua}","raw":"{}"}}"#, net_name(net)?, hex(&raw)))
}

/// Trial-decrypts compact Orchard and Ironwood actions with a set of incoming
/// keys. The note commitment is recomputed by the `orchard` crate, so a data
/// provider cannot alter the value or recipient of a matched action.
pub fn scan(uivks: &str, records: &[u8]) -> Result<String, String> {
    if records.len() % RECORD != 0 {
        return Err("Malformed compact action data".into());
    }
    let keys = uivks
        .lines()
        .map(|k| parse_ivk(k).map(|(_, i)| PreparedIncomingViewingKey::new(&i)))
        .collect::<Result<Vec<_>, _>>()?;
    let (mut old, mut iron) = (vec![], vec![]);
    let (mut old_i, mut iron_i) = (vec![], vec![]);
    for (n, r) in records.chunks_exact(RECORD).enumerate() {
        let f = |a: usize| -> [u8; 32] { r[a..a + 32].try_into().unwrap() };
        let nf: Option<Nullifier> = Nullifier::from_bytes(&f(1)).into();
        let cmx: Option<ExtractedNoteCommitment> = ExtractedNoteCommitment::from_bytes(&f(33)).into();
        let (Some(nf), Some(cmx)) = (nf, cmx) else {
            return Err("Invalid compact action".into());
        };
        let act = CompactAction::from_parts(nf, cmx, EphemeralKeyBytes(f(65)), r[97..149].try_into().unwrap());
        match r[0] {
            1 => {
                old.push((OrchardDomain::for_compact_action(&act), act));
                old_i.push(n);
            }
            2 => {
                iron.push((IronwoodDomain::for_compact_action(&act), act));
                iron_i.push(n);
            }
            _ => return Err("Unknown shielded pool".into()),
        }
    }
    let mut hits = vec![];
    let mut push = |i: usize, k: usize, v: u64, to: &OrchardAddress| {
        hits.push(format!(
            r#"{{"action":{i},"key":{k},"zat":"{v}","to":"{}"}}"#,
            hex(&to.to_raw_address_bytes())
        ))
    };
    for (n, h) in batch::try_compact_note_decryption(&keys, &old).into_iter().enumerate() {
        if let Some(((note, to), k)) = h {
            push(old_i[n], k, note.value().inner(), &to);
        }
    }
    for (n, h) in batch::try_compact_note_decryption(&keys, &iron).into_iter().enumerate() {
        if let Some(((note, to), k)) = h {
            push(iron_i[n], k, note.value().inner(), &to);
        }
    }
    Ok(format!("[{}]", hits.join(",")))
}

// ---- WASM ABI: buffers in, one length-prefixed UTF-8 buffer out ----

#[no_mangle]
pub extern "C" fn alloc(len: usize) -> *mut u8 {
    Box::into_raw(vec![0u8; len].into_boxed_slice()) as *mut u8
}
/// # Safety
/// `ptr`/`len` must come from `alloc`, or be an `out` buffer and its full size.
#[no_mangle]
pub unsafe extern "C" fn dealloc(ptr: *mut u8, len: usize) {
    drop(Box::from_raw(core::ptr::slice_from_raw_parts_mut(ptr, len)));
}
fn out(r: Result<String, String>) -> *mut u8 {
    let (tag, s) = match r {
        Ok(s) => (0u8, s),
        Err(s) => (1u8, s),
    };
    let mut v = Vec::with_capacity(5 + s.len());
    v.extend_from_slice(&(s.len() as u32).to_le_bytes());
    v.push(tag);
    v.extend_from_slice(s.as_bytes());
    Box::into_raw(v.into_boxed_slice()) as *mut u8
}
/// op: 0 address(a) · 1 narrow_key(a, b) · 2 derive(a, b) · 3 scan(a, b)
/// # Safety
/// Both pointer/length pairs must describe readable buffers from `alloc`.
#[no_mangle]
pub unsafe extern "C" fn call(op: u32, a: *const u8, al: usize, b: *const u8, bl: usize) -> *mut u8 {
    let (a, b) = (core::slice::from_raw_parts(a, al), core::slice::from_raw_parts(b, bl));
    let Ok(a) = core::str::from_utf8(a) else { return out(Err("Invalid text".into())) };
    if op == 3 {
        return out(scan(a, b));
    }
    let Ok(b) = core::str::from_utf8(b) else { return out(Err("Invalid text".into())) };
    out(match op {
        0 => address(a),
        1 => narrow_key(a, b),
        2 => derive(a, b),
        _ => Err("Unknown operation".into()),
    })
}
