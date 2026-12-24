//! Taking a lock that a panic on another thread left poisoned.

use std::sync::{Mutex, MutexGuard, PoisonError};

/// The value behind a lock, also after a thread panicked while it held it. Each lock here guards one
/// plain value that is written whole, so it is never half written, and one panic does not make every
/// later command panic too.
pub(crate) fn locked<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(PoisonError::into_inner)
}

#[cfg(test)]
mod tests {
    use super::locked;
    use std::sync::{Arc, Mutex};

    #[test]
    fn a_lock_still_answers_after_a_panic_that_held_it() {
        let port = Arc::new(Mutex::new(Some(4000)));
        let held = Arc::clone(&port);
        let ended = std::thread::spawn(move || {
            let _guard = held.lock();
            panic!("a panic that holds the lock");
        })
        .join();
        assert!(ended.is_err());
        assert!(port.is_poisoned());
        assert_eq!(*locked(&port), Some(4000));
    }
}
