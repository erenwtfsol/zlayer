//! Encrypts a note to a raw Orchard address and prints it as a compact action record.
//! Test tool. Usage: note <raw address hex> <zatoshi> <pool 1|2> <seed 0..99>
use orchard::{
    note::{ExtractedNoteCommitment, Note, NoteVersion, Nullifier, RandomSeed, Rho},
    note_encryption::{IronwoodDomain, IronwoodNoteEncryption, OrchardDomain, OrchardNoteEncryption},
    value::NoteValue,
    Address,
};
use zcash_note_encryption::Domain;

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
    let a: Vec<String> = std::env::args().collect();
    let raw: Vec<u8> = (0..43).map(|i| u8::from_str_radix(&a[1][i * 2..i * 2 + 2], 16).unwrap()).collect();
    let to = Address::from_raw_address_bytes(&raw.try_into().unwrap()).unwrap();
    println!("{}", record(a[3].parse().unwrap(), to, a[2].parse().unwrap(), a[4].parse().unwrap()));
}
