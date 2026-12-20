//! Hybrid Logical Clock (HLC) and Last-Write-Wins (LWW) field wrapper.

use serde::{Deserialize, Serialize};
use std::time::{SystemTime, UNIX_EPOCH};

/// A totally-ordered Hybrid Logical Clock timestamp.
///
/// Ordering compares `(wall_ms, logical, node)` lexicographically, yielding a
/// deterministic total order across distributed replicas without synchronized
/// wall clocks.
#[derive(Debug, Clone, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
pub struct Hlc {
    pub wall_ms: u64,
    pub logical: u32,
    pub node: String,
}

impl Hlc {
    pub fn new(wall_ms: u64, logical: u32, node: impl Into<String>) -> Self {
        Self {
            wall_ms,
            logical,
            node: node.into(),
        }
    }

    /// Returns the zero sentinel HLC used for initial empty state.
    pub fn zero() -> Self {
        Self {
            wall_ms: 0,
            logical: 0,
            node: String::new(),
        }
    }

    pub fn is_zero(&self) -> bool {
        self.wall_ms == 0 && self.logical == 0 && self.node.is_empty()
    }
}

/// Stateful HLC generator for a single daemon / node.
#[derive(Debug, Clone)]
pub struct HlcClock {
    node: String,
    last: Hlc,
}

impl HlcClock {
    pub fn new(node: impl Into<String>) -> Self {
        let node = node.into();
        let last = Hlc::new(0, 0, node.clone());
        Self { node, last }
    }

    pub fn node(&self) -> &str {
        &self.node
    }

    pub fn last(&self) -> &Hlc {
        &self.last
    }

    /// Generate the next strictly monotonic timestamp for a local event.
    pub fn tick(&mut self, now_ms: u64) -> Hlc {
        if now_ms > self.last.wall_ms {
            self.last = Hlc::new(now_ms, 0, self.node.clone());
        } else {
            self.last = Hlc::new(
                self.last.wall_ms,
                self.last.logical.saturating_add(1),
                self.node.clone(),
            );
        }
        self.last.clone()
    }

    /// Advance the local clock after observing a remote HLC timestamp.
    pub fn observe(&mut self, remote: &Hlc, now_ms: u64) -> Hlc {
        let max_wall = now_ms.max(self.last.wall_ms).max(remote.wall_ms);
        let logical = if max_wall == self.last.wall_ms && max_wall == remote.wall_ms {
            self.last.logical.max(remote.logical).saturating_add(1)
        } else if max_wall == self.last.wall_ms {
            self.last.logical.saturating_add(1)
        } else if max_wall == remote.wall_ms {
            remote.logical.saturating_add(1)
        } else {
            0
        };
        self.last = Hlc::new(max_wall, logical, self.node.clone());
        self.last.clone()
    }
}

/// Returns current wall clock time in milliseconds since UNIX epoch.
pub fn system_now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

/// A single mutable field stamped with an HLC for conflict-free LWW merges.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Lww<T> {
    pub value: T,
    pub ts: Hlc,
}

impl<T> Lww<T> {
    pub fn new(value: T, ts: Hlc) -> Self {
        Self { value, ts }
    }

    /// Apply a new value only if `ts` is strictly newer than the current stamp.
    pub fn set(&mut self, value: T, ts: Hlc) -> bool {
        if ts > self.ts {
            self.value = value;
            self.ts = ts;
            true
        } else {
            false
        }
    }
}

impl<T: Default> Default for Lww<T> {
    fn default() -> Self {
        Self::new(T::default(), Hlc::zero())
    }
}

impl<T: Clone + Ord> Lww<T> {
    /// Deterministic, commutative, associative, and idempotent LWW merge.
    ///
    /// When timestamps differ, the higher HLC wins. If two synthetic records
    /// carry the exact same HLC with differing values, the higher value wins
    /// deterministically so commutativity still holds unconditionally.
    pub fn merge(&self, other: &Self) -> Self {
        match self.ts.cmp(&other.ts) {
            std::cmp::Ordering::Greater => self.clone(),
            std::cmp::Ordering::Less => other.clone(),
            std::cmp::Ordering::Equal => {
                if self.value >= other.value {
                    self.clone()
                } else {
                    other.clone()
                }
            }
        }
    }
}
