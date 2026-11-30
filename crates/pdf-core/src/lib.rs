#![forbid(unsafe_code)]

use wasm_bindgen::prelude::*;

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
