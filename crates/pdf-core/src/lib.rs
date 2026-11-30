#![forbid(unsafe_code)]

use wasm_bindgen::prelude::*;

mod images;
mod merge;

#[wasm_bindgen]
pub fn engine_version() -> String {
    env!("CARGO_PKG_VERSION").to_owned()
}

#[wasm_bindgen]
pub fn inspect_pdf(bytes: &[u8]) -> Result<JsValue, JsValue> {
    let inspection = merge::inspect(bytes).map_err(|error| JsValue::from_str(error.code()))?;
    serde_wasm_bindgen::to_value(&inspection).map_err(|_| JsValue::from_str("invalid"))
}

#[wasm_bindgen]
pub fn merge_pdfs(inputs: JsValue, selections: JsValue) -> Result<Vec<u8>, JsValue> {
    let inputs: Vec<serde_bytes::ByteBuf> =
        serde_wasm_bindgen::from_value(inputs).map_err(|_| JsValue::from_str("invalid"))?;
    let inputs: Vec<Vec<u8>> = inputs
        .into_iter()
        .map(serde_bytes::ByteBuf::into_vec)
        .collect();
    let selections: Vec<Vec<u32>> =
        serde_wasm_bindgen::from_value(selections).map_err(|_| JsValue::from_str("selection"))?;
    merge::merge(&inputs, &selections).map_err(|error| {
        serde_wasm_bindgen::to_value(&error).unwrap_or_else(|_| JsValue::from_str("invalid"))
    })
}

fn structured_error(error: merge::MergeFailure) -> JsValue {
    serde_wasm_bindgen::to_value(&error).unwrap_or_else(|_| JsValue::from_str("invalid"))
}

#[wasm_bindgen]
pub fn split_pdf(bytes: &[u8], selection: JsValue) -> Result<JsValue, JsValue> {
    let selection: Option<Vec<u32>> = serde_wasm_bindgen::from_value(selection).ok();
    let parts: Vec<serde_bytes::ByteBuf> = merge::split(bytes, selection.as_deref())
        .map_err(structured_error)?
        .into_iter()
        .map(serde_bytes::ByteBuf::from)
        .collect();
    serde_wasm_bindgen::to_value(&parts).map_err(|_| JsValue::from_str("invalid"))
}

#[wasm_bindgen]
pub fn organize_pdf(bytes: &[u8], plan: JsValue) -> Result<Vec<u8>, JsValue> {
    let plan: Option<Vec<merge::PageSelection>> = serde_wasm_bindgen::from_value(plan).ok();
    merge::organize(bytes, plan.as_deref()).map_err(structured_error)
}

#[wasm_bindgen]
pub fn images_to_pdf(images: JsValue, options: JsValue) -> Result<Vec<u8>, JsValue> {
    let images: Vec<images::Image> = serde_wasm_bindgen::from_value(images)
        .map_err(|_| structured_error(merge::Failure::Invalid.into()))?;
    let options: images::Options = serde_wasm_bindgen::from_value(options)
        .map_err(|_| structured_error(merge::Failure::Invalid.into()))?;
    images::convert(images, options).map_err(structured_error)
}
