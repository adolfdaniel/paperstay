use std::collections::{BTreeMap, HashSet};

use lopdf::{dictionary, Dictionary, Document, LoadOptions, Object, ObjectId, Stream};
use serde::{Deserialize, Serialize};

pub const MAX_INPUT_BYTES: usize = 20 * 1024 * 1024;
pub const MAX_PAGES: usize = 200;
const MAX_OBJECTS: usize = 50_000;
const MAX_DEPTH: usize = 64;
const MAX_OUTPUT_BYTES: usize = 40 * 1024 * 1024;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Failure {
    Invalid,
    Encrypted,
    Unsupported,
    Limit,
    Selection,
}

impl Failure {
    pub fn code(self) -> &'static str {
        match self {
            Self::Invalid => "invalid",
            Self::Encrypted => "encrypted",
            Self::Unsupported => "unsupported",
            Self::Limit => "limit",
            Self::Selection => "selection",
        }
    }
}

type Result<T> = std::result::Result<T, Failure>;

#[derive(Debug, Serialize)]
pub struct MergeFailure {
    pub code: Failure,
    #[serde(rename = "inputIndex")]
    pub input_index: Option<usize>,
}

impl From<Failure> for MergeFailure {
    fn from(code: Failure) -> Self {
        Self {
            code,
            input_index: None,
        }
    }
}

#[derive(Serialize)]
pub struct Inspection {
    pub pages: usize,
}

fn resolve<'a>(doc: &'a Document, obj: &'a Object) -> Result<&'a Object> {
    doc.dereference(obj)
        .map(|(_, value)| value)
        .map_err(|_| Failure::Invalid)
}

fn dictionary<'a>(doc: &'a Document, obj: &'a Object) -> Result<&'a Dictionary> {
    resolve(doc, obj)?.as_dict().map_err(|_| Failure::Invalid)
}

fn check_keys(dict: &Dictionary, allowed: &[&[u8]]) -> Result<()> {
    if dict
        .iter()
        .any(|(key, _)| !allowed.contains(&key.as_slice()))
    {
        return Err(Failure::Unsupported);
    }
    Ok(())
}

fn check_object(obj: &Object, depth: usize, budget: &mut usize) -> Result<()> {
    if depth > MAX_DEPTH || *budget == 0 {
        return Err(Failure::Limit);
    }
    *budget -= 1;
    match obj {
        Object::Array(array) => {
            for value in array {
                check_object(value, depth + 1, budget)?;
            }
        }
        Object::Dictionary(dict) | Object::Stream(Stream { dict, .. }) => {
            // Conservatively reject document semantics the spike cannot preserve.
            for (key, value) in dict {
                if [
                    b"AA".as_slice(),
                    b"OpenAction",
                    b"JavaScript",
                    b"JS",
                    b"AcroForm",
                    b"XFA",
                    b"OCProperties",
                    b"OC",
                    b"EmbeddedFiles",
                    b"AF",
                    b"StructTreeRoot",
                    b"StructParents",
                    b"Outlines",
                    b"ByteRange",
                    b"SigFlags",
                    b"Perms",
                    b"SMaskInData",
                ]
                .contains(&key.as_slice())
                {
                    return Err(Failure::Unsupported);
                }
                if matches!(value, Object::Name(name) if [b"Sig".as_slice(), b"JavaScript", b"Launch", b"RichMedia", b"GoToR", b"Filespec"].contains(&name.as_slice()))
                {
                    return Err(Failure::Unsupported);
                }
                check_object(value, depth + 1, budget)?;
            }
        }
        _ => {}
    }
    Ok(())
}

fn load(bytes: &[u8]) -> Result<Document> {
    if bytes.is_empty() {
        return Err(Failure::Invalid);
    }
    if bytes.len() > MAX_INPUT_BYTES {
        return Err(Failure::Limit);
    }
    let doc = Document::load_mem_with_options(
        bytes,
        LoadOptions {
            strict: true,
            max_decompressed_size: Some(8 * 1024 * 1024),
            ..Default::default()
        },
    )
    .map_err(|_| Failure::Invalid)?;
    if doc.is_encrypted() || doc.encryption_state.is_some() {
        return Err(Failure::Encrypted);
    }
    if doc.objects.len() > MAX_OBJECTS {
        return Err(Failure::Limit);
    }
    let catalog = doc.catalog().map_err(|_| Failure::Invalid)?;
    check_keys(
        catalog,
        &[b"Type", b"Pages", b"Metadata", b"PageMode", b"PageLayout"],
    )?;
    let mut budget = 500_000;
    for obj in doc.objects.values() {
        if let Object::Stream(stream) = obj {
            if stream
                .dict
                .get(b"Subtype")
                .ok()
                .and_then(|value| resolve(&doc, value).ok())
                .and_then(|value| value.as_name().ok())
                == Some(b"Image")
            {
                let size = |key| -> Result<i64> {
                    resolve(&doc, stream.dict.get(key).map_err(|_| Failure::Invalid)?)?
                        .as_i64()
                        .map_err(|_| Failure::Invalid)
                };
                let width = size(b"Width")?;
                let height = size(b"Height")?;
                if width <= 0 || height <= 0 {
                    return Err(Failure::Invalid);
                }
                if width
                    .checked_mul(height)
                    .is_none_or(|pixels| pixels > 16_000_000)
                {
                    return Err(Failure::Limit);
                }
            }
        }
        check_object(obj, 0, &mut budget)?;
    }
    Ok(doc)
}

struct Page {
    id: ObjectId,
    dict: Dictionary,
}

fn pages(doc: &Document) -> Result<Vec<Page>> {
    fn walk(
        doc: &Document,
        id: ObjectId,
        inherited: &Dictionary,
        seen: &mut HashSet<ObjectId>,
        output: &mut Vec<Page>,
        depth: usize,
        parent: Option<ObjectId>,
    ) -> Result<()> {
        if depth > MAX_DEPTH || seen.len() > MAX_OBJECTS {
            return Err(Failure::Limit);
        }
        if !seen.insert(id) {
            return Err(Failure::Invalid);
        }
        let node = doc.get_dictionary(id).map_err(|_| Failure::Invalid)?;
        match parent {
            Some(expected) => {
                if node.get(b"Parent").and_then(Object::as_reference).ok() != Some(expected) {
                    return Err(Failure::Invalid);
                }
            }
            None if node.has(b"Parent") => return Err(Failure::Invalid),
            None => {}
        }
        let mut properties = inherited.clone();
        for key in [b"Resources".as_slice(), b"MediaBox", b"CropBox", b"Rotate"] {
            if let Ok(value) = node.get(key) {
                properties.set(key.to_vec(), value.clone());
            }
        }
        match node.get(b"Type").and_then(Object::as_name) {
            Ok(b"Pages") => {
                check_keys(
                    node,
                    &[
                        b"Type",
                        b"Parent",
                        b"Kids",
                        b"Count",
                        b"Resources",
                        b"MediaBox",
                        b"CropBox",
                        b"Rotate",
                    ],
                )?;
                let kids = resolve(doc, node.get(b"Kids").map_err(|_| Failure::Invalid)?)?
                    .as_array()
                    .map_err(|_| Failure::Invalid)?;
                let before = output.len();
                for child in kids {
                    walk(
                        doc,
                        child.as_reference().map_err(|_| Failure::Invalid)?,
                        &properties,
                        seen,
                        output,
                        depth + 1,
                        Some(id),
                    )?;
                }
                if node.get(b"Count").and_then(Object::as_i64).ok()
                    != Some((output.len() - before) as i64)
                {
                    return Err(Failure::Invalid);
                }
            }
            Ok(b"Page") => {
                check_keys(
                    node,
                    &[
                        b"Type",
                        b"Parent",
                        b"Resources",
                        b"Contents",
                        b"MediaBox",
                        b"CropBox",
                        b"Rotate",
                        b"TrimBox",
                        b"BleedBox",
                        b"ArtBox",
                        b"Trans",
                        b"Annots",
                    ],
                )?;
                if let Ok(annots) = node.get(b"Annots") {
                    if !resolve(doc, annots)?
                        .as_array()
                        .map_err(|_| Failure::Invalid)?
                        .is_empty()
                    {
                        return Err(Failure::Unsupported);
                    }
                }
                let mut page = node.clone();
                if let Ok(transition) = node.get(b"Trans") {
                    if dictionary(doc, transition)?.iter().next().is_some() {
                        return Err(Failure::Unsupported);
                    }
                }
                page.remove(b"Trans");
                page.remove(b"Parent");
                page.remove(b"Annots");
                for (key, value) in &properties {
                    if !page.has(key) {
                        page.set(key.clone(), value.clone());
                    }
                }
                for key in [
                    b"MediaBox".as_slice(),
                    b"CropBox",
                    b"TrimBox",
                    b"BleedBox",
                    b"ArtBox",
                ] {
                    if let Ok(value) = page.get(key) {
                        let coords = resolve(doc, value)?
                            .as_array()
                            .map_err(|_| Failure::Invalid)?;
                        if coords.len() != 4 {
                            return Err(Failure::Invalid);
                        }
                        let nums: Vec<f32> = coords
                            .iter()
                            .map(|v| resolve(doc, v)?.as_float().map_err(|_| Failure::Invalid))
                            .collect::<Result<_>>()?;
                        if nums.iter().any(|v| !v.is_finite())
                            || nums[2] <= nums[0]
                            || nums[3] <= nums[1]
                        {
                            return Err(Failure::Invalid);
                        }
                    } else if key == b"MediaBox" {
                        return Err(Failure::Invalid);
                    }
                }
                if let Ok(value) = page.get(b"Rotate") {
                    if resolve(doc, value)?
                        .as_i64()
                        .map_err(|_| Failure::Invalid)?
                        % 90
                        != 0
                    {
                        return Err(Failure::Unsupported);
                    }
                }
                if let Ok(resources) = page.get(b"Resources") {
                    dictionary(doc, resources)?;
                }
                output.push(Page { id, dict: page });
                if output.len() > MAX_PAGES {
                    return Err(Failure::Limit);
                }
            }
            _ => return Err(Failure::Invalid),
        }
        Ok(())
    }

    let root = doc
        .catalog()
        .map_err(|_| Failure::Invalid)?
        .get(b"Pages")
        .and_then(Object::as_reference)
        .map_err(|_| Failure::Invalid)?;
    let mut output = Vec::new();
    walk(
        doc,
        root,
        &Dictionary::new(),
        &mut HashSet::new(),
        &mut output,
        0,
        None,
    )?;
    if output.is_empty() {
        return Err(Failure::Invalid);
    }
    Ok(output)
}

pub fn inspect(bytes: &[u8]) -> Result<Inspection> {
    let doc = load(bytes)?;
    Ok(Inspection {
        pages: pages(&doc)?.len(),
    })
}

struct Copier<'a> {
    source: &'a Document,
    output: &'a mut Document,
    mapped: BTreeMap<ObjectId, ObjectId>,
    page_ids: HashSet<ObjectId>,
    budget: usize,
}

impl Copier<'_> {
    fn copy(&mut self, obj: &Object, depth: usize) -> Result<Object> {
        if depth > MAX_DEPTH || self.budget == 0 || self.output.objects.len() > MAX_OBJECTS {
            return Err(Failure::Limit);
        }
        self.budget -= 1;
        match obj {
            Object::Reference(id) => {
                // Page references require destination semantics; unsupported in this spike.
                if self.page_ids.contains(id) {
                    return Err(Failure::Unsupported);
                }
                if let Some(mapped) = self.mapped.get(id) {
                    return Ok(Object::Reference(*mapped));
                }
                let original = self.source.objects.get(id).ok_or(Failure::Invalid)?;
                let mapped = self.output.new_object_id();
                self.mapped.insert(*id, mapped);
                let copy = self.copy(original, depth + 1)?;
                self.output.objects.insert(mapped, copy);
                Ok(Object::Reference(mapped))
            }
            Object::Array(values) => values
                .iter()
                .map(|value| self.copy(value, depth + 1))
                .collect::<Result<Vec<_>>>()
                .map(Object::Array),
            Object::Dictionary(dict) => Ok(Object::Dictionary(self.copy_dict(dict, depth)?)),
            Object::Stream(stream) => {
                let mut copy = stream.clone();
                copy.dict = self.copy_dict(&stream.dict, depth)?;
                Ok(Object::Stream(copy))
            }
            other => Ok(other.clone()),
        }
    }

    fn copy_dict(&mut self, dict: &Dictionary, depth: usize) -> Result<Dictionary> {
        let mut output = Dictionary::new();
        for (key, value) in dict {
            output.set(key.clone(), self.copy(value, depth + 1)?);
        }
        Ok(output)
    }
}

#[derive(Deserialize)]
pub struct PageSelection {
    pub page: u32,
    pub rotation: u16,
}

fn append_pages(
    source: &Document,
    source_pages: &[Page],
    selection: impl ExactSizeIterator<Item = (u32, Option<u16>)>,
    output: &mut Document,
    root: ObjectId,
    kids: &mut Vec<Object>,
) -> Result<()> {
    if selection.len() == 0 || selection.len() > MAX_PAGES {
        return Err(Failure::Selection);
    }
    let mut seen = HashSet::new();
    let mut copier = Copier {
        source,
        output,
        mapped: BTreeMap::new(),
        page_ids: source_pages.iter().map(|page| page.id).collect(),
        budget: 500_000,
    };
    for (number, rotation) in selection {
        if number == 0 || !seen.insert(number) {
            return Err(Failure::Selection);
        }
        let page = source_pages
            .get((number - 1) as usize)
            .ok_or(Failure::Selection)?;
        let rotation = rotation
            .map(|rotation| {
                if ![0, 90, 180, 270].contains(&rotation) {
                    return Err(Failure::Selection);
                }
                let source_rotation = match page.dict.get(b"Rotate") {
                    Ok(value) => resolve(source, value)?
                        .as_i64()
                        .map_err(|_| Failure::Invalid)?,
                    Err(_) => 0,
                };
                Ok((source_rotation.rem_euclid(360) + i64::from(rotation)) % 360)
            })
            .transpose()?;
        let mut dict = copier.copy_dict(&page.dict, 0)?;
        if let Some(rotation) = rotation {
            dict.set("Rotate", rotation);
        }
        dict.set("Parent", root);
        kids.push(Object::Reference(copier.output.add_object(dict)));
        if kids.len() > MAX_PAGES {
            return Err(Failure::Limit);
        }
    }
    Ok(())
}

pub fn organize(
    bytes: &[u8],
    plan: Option<&[PageSelection]>,
) -> std::result::Result<Vec<u8>, MergeFailure> {
    let organize = || -> Result<Vec<u8>> {
        let source = load(bytes)?;
        let source_pages = pages(&source)?;
        let plan = plan.ok_or(Failure::Selection)?;
        let mut output = Document::with_version("1.7");
        let root = output.new_object_id();
        let mut kids = Vec::new();
        append_pages(
            &source,
            &source_pages,
            plan.iter().map(|entry| (entry.page, Some(entry.rotation))),
            &mut output,
            root,
            &mut kids,
        )?;
        finish(output, root, kids)
    };
    organize().map_err(|code| MergeFailure {
        code,
        input_index: Some(0),
    })
}

pub fn merge(
    inputs: &[Vec<u8>],
    selections: &[Vec<u32>],
) -> std::result::Result<Vec<u8>, MergeFailure> {
    if inputs.is_empty() || inputs.len() != selections.len() || inputs.len() > 20 {
        return Err(Failure::Selection.into());
    }
    if inputs.iter().map(Vec::len).sum::<usize>() > MAX_INPUT_BYTES {
        return Err(Failure::Limit.into());
    }
    let mut output = Document::with_version("1.7");
    let root = output.new_object_id();
    let mut kids = Vec::new();
    for (index, (bytes, selection)) in inputs.iter().zip(selections).enumerate() {
        let mut append = || -> Result<()> {
            let source = load(bytes)?;
            let source_pages = pages(&source)?;
            append_pages(
                &source,
                &source_pages,
                selection.iter().map(|number| (*number, None)),
                &mut output,
                root,
                &mut kids,
            )
        };
        append().map_err(|code| MergeFailure {
            code,
            input_index: Some(index),
        })?;
    }
    finish(output, root, kids).map_err(Into::into)
}

pub fn split(
    bytes: &[u8],
    selection: Option<&[u32]>,
) -> std::result::Result<Vec<Vec<u8>>, MergeFailure> {
    let split = || -> Result<Vec<Vec<u8>>> {
        let source = load(bytes)?;
        let source_pages = pages(&source)?;
        let selection = selection.ok_or(Failure::Selection)?;
        let mut seen = HashSet::new();
        if selection.is_empty()
            || selection.len() > MAX_PAGES
            || selection.iter().any(|page| {
                *page == 0 || *page as usize > source_pages.len() || !seen.insert(*page)
            })
        {
            return Err(Failure::Selection);
        }
        let mut parts = Vec::new();
        let mut total = 0;
        for page in selection {
            let mut output = Document::with_version("1.7");
            let root = output.new_object_id();
            let mut kids = Vec::new();
            append_pages(
                &source,
                &source_pages,
                std::iter::once((*page, None)),
                &mut output,
                root,
                &mut kids,
            )?;
            let bytes = finish(output, root, kids)?;
            total += bytes.len();
            if total > MAX_OUTPUT_BYTES {
                return Err(Failure::Limit);
            }
            parts.push(bytes);
        }
        Ok(parts)
    };
    split().map_err(|code| MergeFailure {
        code,
        input_index: Some(0),
    })
}

pub(crate) fn finish(mut output: Document, root: ObjectId, kids: Vec<Object>) -> Result<Vec<u8>> {
    output.objects.insert(
        root,
        dictionary! {
            "Type" => "Pages",
            "Count" => kids.len() as i64,
            "Kids" => kids,
        }
        .into(),
    );
    let catalog = output.add_object(dictionary! { "Type" => "Catalog", "Pages" => root });
    output.trailer.set("Root", catalog);
    let mut bytes = Vec::new();
    output.save_to(&mut bytes).map_err(|_| Failure::Invalid)?;
    if bytes.len() > MAX_OUTPUT_BYTES {
        return Err(Failure::Limit);
    }
    Ok(bytes)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{fs, path::PathBuf};

    fn fixture(name: &str) -> Vec<u8> {
        fs::read(
            PathBuf::from(env!("CARGO_MANIFEST_DIR"))
                .join("../../tests/fixtures")
                .join(name),
        )
        .expect("Generate fixtures first")
    }

    #[test]
    fn merges_inherited_shared_cyclic_resources_and_selected_page_order() {
        let bytes = fixture("inherited.pdf");
        let source = load(&bytes).unwrap();
        let raw_page = source.get_dictionary(source.get_pages()[&1]).unwrap();
        for key in [b"Resources".as_slice(), b"MediaBox", b"CropBox", b"Rotate"] {
            assert!(
                !raw_page.has(key),
                "Fixture must actually inherit attributes"
            );
        }
        let merged = merge(&[bytes.clone(), bytes], &[vec![2, 1], vec![1]]).unwrap();
        let doc = Document::load_mem(&merged).unwrap();
        let pages = pages(&doc).unwrap();
        assert_eq!(pages.len(), 3);
        assert_eq!(pages[0].dict.get(b"Rotate").unwrap().as_i64().unwrap(), 90);
        assert_eq!(pages[1].dict.get(b"Rotate").unwrap().as_i64().unwrap(), 90);
        assert_eq!(
            pages[1].dict.get(b"CropBox").unwrap(),
            &Object::Array(vec![20.into(), 30.into(), 380.into(), 570.into()])
        );
        assert!(doc.extract_text(&[2]).unwrap().contains("Ωπ"));
        let output =
            PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../target/native-merged.pdf");
        fs::write(output, merged).unwrap();
    }

    #[test]
    fn rejects_encryption_including_empty_user_password() {
        for name in ["encrypted.pdf", "empty-password.pdf"] {
            assert_eq!(inspect(&fixture(name)).err(), Some(Failure::Encrypted));
        }
    }

    #[test]
    fn rejects_unpreserved_interactivity_and_broken_documents() {
        for name in ["linked.pdf", "actions.pdf"] {
            assert_eq!(inspect(&fixture(name)).err(), Some(Failure::Unsupported));
        }
        assert_eq!(
            inspect(&fixture("malformed.pdf")).err(),
            Some(Failure::Invalid)
        );
    }

    #[test]
    fn rejects_bad_selections_and_input_limits() {
        for selection in [vec![], vec![0], vec![3], vec![1, 1]] {
            assert_eq!(
                merge(&[fixture("mixed.pdf")], &[selection])
                    .err()
                    .map(|e| e.code),
                Some(Failure::Selection)
            );
        }

        assert_eq!(
            inspect(&vec![0; MAX_INPUT_BYTES + 1]).err(),
            Some(Failure::Limit)
        );
    }

    #[test]
    fn splits_selected_pages_atomically_and_rejects_bad_selections() {
        let input = fixture("inherited.pdf");
        let parts = split(&input, Some(&[2, 1])).unwrap();
        assert_eq!(parts.len(), 2);
        for part in parts {
            let doc = Document::load_mem(&part).unwrap();
            let output = pages(&doc).unwrap();
            assert_eq!(output.len(), 1);
            assert_eq!(output[0].dict.get(b"Rotate").unwrap().as_i64().unwrap(), 90);
        }
        for selection in [vec![], vec![0], vec![3], vec![1, 1]] {
            assert_eq!(
                split(&input, Some(&selection)).unwrap_err().code,
                Failure::Selection
            );
        }
        assert_eq!(
            split(&fixture("late-page-reference.pdf"), Some(&[1, 2]))
                .unwrap_err()
                .code,
            Failure::Unsupported
        );
    }

    #[test]
    fn handles_object_streams_and_reports_the_failing_merge_input() {
        assert_eq!(inspect(&fixture("object-streams.pdf")).unwrap().pages, 2);
        let failure = merge(
            &[fixture("mixed.pdf"), fixture("linked.pdf")],
            &[vec![1], vec![1]],
        )
        .unwrap_err();
        assert_eq!(failure.code, Failure::Unsupported);
        assert_eq!(failure.input_index, Some(1));
    }

    #[test]
    fn rejects_inconsistent_and_cyclic_page_trees() {
        let mut doc = load(&fixture("mixed.pdf")).unwrap();
        let first = doc.get_pages()[&1];
        doc.get_dictionary_mut(first).unwrap().set("Parent", first);
        assert_eq!(pages(&doc).err(), Some(Failure::Invalid));
        let root = doc
            .catalog()
            .unwrap()
            .get(b"Pages")
            .unwrap()
            .as_reference()
            .unwrap();
        doc.get_dictionary_mut(root)
            .unwrap()
            .set("Kids", vec![Object::Reference(root)]);
        assert_eq!(pages(&doc).err(), Some(Failure::Invalid));
    }

    #[test]
    fn counts_nested_container_depth_once() {
        let source = Document::new();
        let mut output = Document::new();
        let mut object = Object::Integer(1);
        for _ in 0..40 {
            object = Object::Dictionary(dictionary! { "Nested" => object });
        }
        let mut copier = Copier {
            source: &source,
            output: &mut output,
            mapped: BTreeMap::new(),
            page_ids: HashSet::new(),
            budget: 500_000,
        };
        assert_eq!(copier.copy(&object, 0).unwrap(), object);
    }

    #[test]
    fn limits_decoded_image_dimensions_before_preview() {
        assert_eq!(inspect(&fixture("images.pdf")).unwrap().pages, 1);
        assert_eq!(
            inspect(&fixture("huge-image.pdf")).err(),
            Some(Failure::Limit)
        );
    }

    #[test]
    fn organizes_order_deletion_and_relative_inherited_rotation() {
        let bytes = fixture("inherited.pdf");
        let plan = [
            PageSelection {
                page: 2,
                rotation: 270,
            },
            PageSelection {
                page: 1,
                rotation: 180,
            },
        ];
        let output = organize(&bytes, Some(&plan)).unwrap();
        let doc = Document::load_mem(&output).unwrap();
        let output_pages = pages(&doc).unwrap();
        assert_eq!(
            output_pages[0]
                .dict
                .get(b"Rotate")
                .unwrap()
                .as_i64()
                .unwrap(),
            0
        );
        assert_eq!(
            output_pages[1]
                .dict
                .get(b"Rotate")
                .unwrap()
                .as_i64()
                .unwrap(),
            270
        );
        let source = load(&bytes).unwrap();
        assert_eq!(
            doc.get_page_content(output_pages[0].id),
            source.get_page_content(source.get_pages()[&2])
        );
        assert!(doc.extract_text(&[2]).unwrap().contains("Ωπ"));
        let deleted = organize(&bytes, Some(&plan[..1])).unwrap();
        let deleted = Document::load_mem(&deleted).unwrap();
        assert_eq!(deleted.get_pages().len(), 1);
        assert_eq!(
            deleted.get_page_content(deleted.get_pages()[&1]),
            source.get_page_content(source.get_pages()[&2])
        );
    }

    #[test]
    fn normalizes_indirect_negative_rotation_without_overflow() {
        let mut doc = load(&fixture("mixed.pdf")).unwrap();
        let first = doc.get_pages()[&1];
        for (rotation, expected) in [(-450, 180), (i64::MAX - 7, 270)] {
            let rotate_id = doc.add_object(Object::Integer(rotation));
            doc.get_dictionary_mut(first)
                .unwrap()
                .set("Rotate", rotate_id);
            let mut bytes = Vec::new();
            doc.save_to(&mut bytes).unwrap();
            let output = organize(
                &bytes,
                Some(&[PageSelection {
                    page: 1,
                    rotation: 270,
                }]),
            )
            .unwrap();
            let output = load(&output).unwrap();
            assert_eq!(
                pages(&output).unwrap()[0]
                    .dict
                    .get(b"Rotate")
                    .unwrap()
                    .as_i64()
                    .unwrap(),
                expected
            );
        }
    }

    #[test]
    fn rejects_invalid_organize_plans_but_always_checks_the_source() {
        for plan in [
            None,
            Some(vec![]),
            Some(vec![(0, 0)]),
            Some(vec![(3, 0)]),
            Some(vec![(1, 0), (1, 90)]),
            Some(vec![(1, 360)]),
            Some(vec![(1, 45)]),
        ] {
            let plan = plan.map(|plan| {
                plan.into_iter()
                    .map(|(page, rotation)| PageSelection { page, rotation })
                    .collect::<Vec<_>>()
            });
            let error = organize(&fixture("mixed.pdf"), plan.as_deref()).unwrap_err();
            assert_eq!(error.code, Failure::Selection);
            assert_eq!(error.input_index, Some(0));
        }
        for (name, code) in [
            ("linked.pdf", Failure::Unsupported),
            ("malformed.pdf", Failure::Invalid),
            ("empty-password.pdf", Failure::Encrypted),
        ] {
            let error = organize(&fixture(name), None).unwrap_err();
            assert_eq!(error.code, code);
            assert_eq!(error.input_index, Some(0));
        }
    }
}
