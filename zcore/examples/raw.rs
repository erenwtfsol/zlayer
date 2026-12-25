//! Prints the raw Orchard receiver of a unified address. Test tool.
use zcash_address::unified::{Address, Container, Encoding, Receiver};
fn main() {
    let (_, _, ua) = Address::decode(&std::env::args().nth(1).unwrap()).unwrap();
    for r in ua.items() {
        if let Receiver::Orchard(b) = r { println!("{}", b.iter().map(|x| format!("{x:02x}")).collect::<String>()); }
    }
}
