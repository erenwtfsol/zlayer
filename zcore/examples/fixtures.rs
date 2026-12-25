//! Prints test fixtures: throwaway keys and genuinely encrypted notes.
//! Run: cargo run --example fixtures > ../test/fixtures.json
use orchard::{
    keys::{FullViewingKey, Scope, SpendingKey},
    note::{ExtractedNoteCommitment, Note, NoteVersion, Nullifier, RandomSeed, Rho},
    note_encryption::{IronwoodDomain, IronwoodNoteEncryption, OrchardDomain, OrchardNoteEncryption},
    value::NoteValue,
    Address,
};
use zcash_address::unified::{self, Encoding, Fvk, Receiver, Revision, Uitem};
use zcash_note_encryption::Domain;
use zcash_protocol::consensus::NetworkType;

fn hex(b: &[u8]) -> String { b.iter().map(|x| format!("{x:02x}")).collect() }
fn record(pool: u8, to: Address, zat: u64, seed: u8) -> String {
    let mut n = [seed; 32]; n[31] = 0;
    let nf = Nullifier::from_bytes(&n).unwrap();
    let rho = Rho::from_bytes(&n).unwrap();
    let rseed = RandomSeed::from_bytes([seed.wrapping_add(7); 32], &rho).unwrap();
    let v = if pool == 2 { NoteVersion::V3 } else { NoteVersion::V2 };
    let note = Note::from_parts(to, NoteValue::from_raw(zat), rho, rseed, v).unwrap();
    let cmx = ExtractedNoteCommitment::from(note.commitment()).to_bytes();
    let (epk, ct) = if pool == 2 {
        let e = IronwoodNoteEncryption::new(None, note, [0u8; 512]);
        (IronwoodDomain::epk_bytes(e.epk()).0, e.encrypt_note_plaintext().as_ref()[..52].to_vec())
    } else {
        let e = OrchardNoteEncryption::new(None, note, [0u8; 512]);
        (OrchardDomain::epk_bytes(e.epk()).0, e.encrypt_note_plaintext().as_ref()[..52].to_vec())
    };
    format!("{:02x}{}{}{}{}", pool, hex(&nf.to_bytes()), hex(&cmx), hex(&epk), hex(&ct))
}
fn main() {
    let mk = |s: u8| FullViewingKey::from(&SpendingKey::from_bytes([s; 32]).unwrap());
    let (m, other) = (mk(7), mk(9));
    let ufvk = |f: &FullViewingKey, n| unified::Ufvk::try_from_items(Revision::R0, vec![Uitem::Data(Fvk::Orchard(f.to_bytes()))]).unwrap().encode(&n);
    let ua = |a: Address, t: bool, n| {
        let mut v = vec![Uitem::Data(Receiver::Orchard(a.to_raw_address_bytes()))];
        if t { v.push(Uitem::Data(Receiver::P2pkh([5; 20]))); }
        unified::Address::try_from_items(Revision::R0, v).unwrap().encode(&n)
    };
    let main_net = NetworkType::Main;
    let one = m.address_at(42u32, Scope::External);
    println!("{{");
    println!(r#" "ufvk":"{}","#, ufvk(&m, main_net));
    println!(r#" "ufvkTest":"{}","#, ufvk(&m, NetworkType::Test));
    println!(r#" "otherUfvk":"{}","#, ufvk(&other, main_net));
    println!(r#" "address":"{}","#, ua(m.address_at(0u32, Scope::External), true, main_net));
    println!(r#" "addressTest":"{}","#, ua(m.address_at(0u32, Scope::External), true, NetworkType::Test));
    println!(r#" "index42":"2a00000000000000000000","#);
    println!(r#" "raw42":"{}","#, hex(&one.to_raw_address_bytes()));
    println!(r#" "ironwood":"{}","#, record(2, one, 123_456_789, 3));
    println!(r#" "orchard":"{}","#, record(1, one, 1_000, 4));
    println!(r#" "wrongWallet":"{}","#, record(2, other.address_at(0u32, Scope::External), 5, 5));
    println!(r#" "sameWalletOtherAddress":"{}""#, record(2, m.address_at(43u32, Scope::External), 6, 6));
    println!("}}");
}
