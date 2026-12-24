//! The Mac App Store build's host tests: the bookmarks file and the keychain account. Apart from
//! `tests.rs` to keep both under the 800-line limit. Like those, they test parsing and rules only;
//! nothing here talks to the keychain or a sidecar.

use super::bookmarks::{Bookmark, MAX_BOOKMARKS, bookmarks_text, parse_bookmarks, with_bookmark};

fn bookmark(path: &str, data: &str) -> Bookmark {
    Bookmark {
        path: path.to_string(),
        data: data.to_string(),
    }
}

#[test]
fn bookmarks_survive_the_file_text() {
    let saved = vec![
        bookmark("/Users/me/data", "AAEC"),
        bookmark("/Users/me/.ssh/id_ed25519", "AwQ="),
    ];
    assert_eq!(parse_bookmarks(&bookmarks_text(&saved)), saved);
}

#[test]
fn a_broken_or_newer_bookmark_file_has_none() {
    assert!(parse_bookmarks("").is_empty());
    assert!(parse_bookmarks("not json").is_empty());
    assert!(
        parse_bookmarks(r#"{"version":2,"bookmarks":[{"path":"/a","data":"AA=="}]}"#).is_empty()
    );
}

#[test]
fn a_new_bookmark_of_a_path_replaces_the_old_one_and_goes_last() {
    let list = vec![bookmark("/a", "1"), bookmark("/b", "2")];
    let list = with_bookmark(list, bookmark("/a", "3"));
    assert_eq!(list, vec![bookmark("/b", "2"), bookmark("/a", "3")]);
}

#[test]
fn past_the_limit_the_oldest_bookmark_goes() {
    let full: Vec<Bookmark> = (0..MAX_BOOKMARKS)
        .map(|i| bookmark(&format!("/f{i}"), "x"))
        .collect();
    let list = with_bookmark(full, bookmark("/new", "y"));
    assert_eq!(list.len(), MAX_BOOKMARKS);
    assert_eq!(list[0].path, "/f1");
    assert_eq!(list.last().unwrap().path, "/new");
}

#[test]
#[cfg(not(feature = "mas"))]
fn the_website_build_keeps_its_keychain_account() {
    // Changing it would orphan every installed user's key and every secret written under it.
    assert_eq!(super::secret_key::ACCOUNT, "db-secret-key");
}

#[test]
#[cfg(feature = "mas")]
fn the_store_build_has_its_own_keychain_account() {
    assert_eq!(super::secret_key::ACCOUNT, "db-secret-key-macappstore");
}
