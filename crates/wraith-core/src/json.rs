//! JSON object boundaries shared by the file, desktop and CLI decoders.
//! Derived Serde structs also accept positional sequences. Named fields are
//! part of our public contract and must survive validation, including duplicates.
use serde::de::{value::MapAccessDeserializer, MapAccess, Visitor};
use serde::{Deserialize, Deserializer};
use std::{fmt, marker::PhantomData};

pub fn named<'de, D, T>(input: D) -> Result<T, D::Error>
where
    D: Deserializer<'de>,
    T: Deserialize<'de>,
{
    struct Object<T>(PhantomData<T>);

    impl<'de, T: Deserialize<'de>> Visitor<'de> for Object<T> {
        type Value = T;

        fn expecting(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
            f.write_str("a JSON object with named fields")
        }

        fn visit_map<A: MapAccess<'de>>(self, map: A) -> Result<T, A::Error> {
            T::deserialize(MapAccessDeserializer::new(map))
        }
    }

    input.deserialize_map(Object(PhantomData))
}

#[derive(Deserialize)]
#[serde(transparent, bound(deserialize = "T: Deserialize<'de>"))]
struct Object<T>(#[serde(deserialize_with = "named")] T);

pub fn objects<'de, D, T>(input: D) -> Result<Vec<T>, D::Error>
where
    D: Deserializer<'de>,
    T: Deserialize<'de>,
{
    Vec::<Object<T>>::deserialize(input).map(|list| list.into_iter().map(|entry| entry.0).collect())
}

pub fn parse<'de, T: Deserialize<'de>>(bytes: &'de [u8]) -> serde_json::Result<T> {
    serde_json::from_slice::<Object<T>>(bytes).map(|entry| entry.0)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[derive(Deserialize)]
    struct Pair {
        key: String,
        number: u32,
    }

    #[derive(Deserialize)]
    struct Document {
        #[serde(deserialize_with = "objects")]
        pairs: Vec<Pair>,
    }

    #[test]
    fn require_objects_at_every_level_and_preserve_duplicate_detection() {
        let parsed: Document = parse(br#"{"pairs":[{"key":"K","number":1}]}"#).unwrap();
        assert_eq!(parsed.pairs[0].key, "K");
        assert_eq!(parsed.pairs[0].number, 1);
        for doc in [
            r#"[[{"key":"K","number":1}]]"#,
            r#"{"pairs":[["K",1]]}"#,
            r#"{"pairs":[{"key":"K","key":"K","number":1}]}"#,
        ] {
            assert!(parse::<Document>(doc.as_bytes()).is_err(), "{doc}");
        }
    }
}
