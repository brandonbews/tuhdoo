//! Pure domain model, Hybrid Logical Clock (HLC), per-field CRDT merge, and
//! display-ID resolution for tuhdoo v2.

/// Schema version written to `meta.json` inside `refs/tuhdoo/data`.
pub const SCHEMA_VERSION: u32 = 1;

/// Hidden Git ref storing canonical tuhdoo data per repository.
pub const DATA_REF: &str = "refs/tuhdoo/data";

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn constants_match_spec() {
        assert_eq!(SCHEMA_VERSION, 1);
        assert_eq!(DATA_REF, "refs/tuhdoo/data");
    }
}
