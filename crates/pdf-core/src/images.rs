use lopdf::{
    content::{Content, Operation},
    dictionary, Document, Object, Stream,
};
use serde::Deserialize;

use crate::merge::{self, Failure, MergeFailure};

const MAX_IMAGES: usize = 20;
const MAX_PIXELS: u64 = 16_000_000;
const MAX_PAGE_POINTS: f32 = 14_400.0;

#[derive(Deserialize)]
pub struct Image {
    pub width: u32,
    pub height: u32,
    pub pixels: serde_bytes::ByteBuf,
}

#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Size {
    Image,
    A4,
    Letter,
}

#[derive(Clone, Copy, Deserialize)]
pub struct Options {
    pub size: Size,
    pub landscape: bool,
}

fn flate_stream(mut stream: Stream) -> Result<Stream, Failure> {
    stream.compress().map_err(|_| Failure::Invalid)?;
    if !stream.dict.has(b"Filter") {
        // lopdf skips compression for short/incompressible data; still use a valid
        // zlib stream with stored DEFLATE blocks so every image is FlateDecode.
        let mut encoded = Vec::with_capacity(stream.content.len() + 16);
        encoded.extend_from_slice(&[0x78, 0x01]);
        let mut a = 1u32;
        let mut b = 0u32;
        let chunks = stream.content.chunks(u16::MAX as usize);
        let count = chunks.len();
        for (index, chunk) in chunks.enumerate() {
            encoded.push(u8::from(index + 1 == count));
            let len = chunk.len() as u16;
            encoded.extend_from_slice(&len.to_le_bytes());
            encoded.extend_from_slice(&(!len).to_le_bytes());
            encoded.extend_from_slice(chunk);
            for byte in chunk {
                a = (a + u32::from(*byte)) % 65_521;
                b = (b + a) % 65_521;
            }
        }
        encoded.extend_from_slice(&((b << 16) | a).to_be_bytes());
        stream.set_content(encoded);
        stream.dict.set("Filter", "FlateDecode");
    }
    Ok(stream)
}

pub fn convert(images: Vec<Image>, options: Options) -> Result<Vec<u8>, MergeFailure> {
    if images.is_empty() {
        return Err(Failure::Invalid.into());
    }
    if images.len() > MAX_IMAGES {
        return Err(Failure::Limit.into());
    }
    let mut total_pixels = 0u64;
    for (index, image) in images.iter().enumerate() {
        let validate = || -> Result<u64, Failure> {
            if image.width == 0 || image.height == 0 {
                return Err(Failure::Invalid);
            }
            let pixels = u64::from(image.width) * u64::from(image.height);
            if pixels > MAX_PIXELS || total_pixels + pixels > MAX_PIXELS {
                return Err(Failure::Limit);
            }
            if image.pixels.len() as u64 != pixels * 3 {
                return Err(Failure::Invalid);
            }
            if matches!(options.size, Size::Image)
                && (image.width as f32 > MAX_PAGE_POINTS || image.height as f32 > MAX_PAGE_POINTS)
            {
                return Err(Failure::Limit);
            }
            Ok(pixels)
        };
        total_pixels += validate().map_err(|code| MergeFailure {
            code,
            input_index: Some(index),
        })?;
    }

    let mut output = Document::with_version("1.7");
    let root = output.new_object_id();
    let mut kids = Vec::with_capacity(images.len());
    for (index, image) in images.into_iter().enumerate() {
        let append = || -> Result<(), Failure> {
            let (width, height) = (image.width as f32, image.height as f32);
            let (mut page_width, mut page_height) = match options.size {
                // Image-sized pages intentionally use one PDF point per pixel.
                Size::Image => (width, height),
                Size::A4 => (595.2756, 841.8898),
                Size::Letter => (612.0, 792.0),
            };
            if options.landscape && !matches!(options.size, Size::Image) {
                std::mem::swap(&mut page_width, &mut page_height);
            }
            let scale = (page_width / width).min(page_height / height);
            let (draw_width, draw_height) = (width * scale, height * scale);
            let (x, y) = (
                (page_width - draw_width) / 2.0,
                (page_height - draw_height) / 2.0,
            );
            let image = flate_stream(Stream::new(
                dictionary! {
                    "Type" => "XObject",
                    "Subtype" => "Image",
                    "Width" => i64::from(image.width),
                    "Height" => i64::from(image.height),
                    "ColorSpace" => "DeviceRGB",
                    "BitsPerComponent" => 8,
                },
                image.pixels.into_vec(),
            ))?;
            let image_id = output.add_object(image);
            let content = Content {
                operations: vec![
                    Operation::new("q", vec![]),
                    Operation::new(
                        "cm",
                        vec![
                            draw_width.into(),
                            0.into(),
                            0.into(),
                            draw_height.into(),
                            x.into(),
                            y.into(),
                        ],
                    ),
                    Operation::new("Do", vec![Object::Name(b"Image".to_vec())]),
                    Operation::new("Q", vec![]),
                ],
            }
            .encode()
            .map_err(|_| Failure::Invalid)?;
            let content_id = output.add_object(Stream::new(dictionary! {}, content));
            let page = output.add_object(dictionary! {
                "Type" => "Page",
                "Parent" => root,
                "MediaBox" => vec![0.into(), 0.into(), page_width.into(), page_height.into()],
                "Resources" => dictionary! { "XObject" => dictionary! { "Image" => image_id } },
                "Contents" => content_id,
            });
            kids.push(Object::Reference(page));
            Ok(())
        };
        append().map_err(|code| MergeFailure {
            code,
            input_index: Some(index),
        })?;
    }
    merge::finish(output, root, kids).map_err(Into::into)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn image(width: u32, height: u32) -> Image {
        Image {
            width,
            height,
            pixels: vec![37; (width * height * 3) as usize].into(),
        }
    }

    fn geometry(doc: &Document, page: lopdf::ObjectId) -> (Vec<f32>, Vec<f32>) {
        let page_dict = doc.get_dictionary(page).unwrap();
        let media = page_dict
            .get(b"MediaBox")
            .unwrap()
            .as_array()
            .unwrap()
            .iter()
            .map(|value| value.as_float().unwrap())
            .collect();
        let content = Content::decode(&doc.get_page_content(page)).unwrap();
        assert_eq!(
            content
                .operations
                .iter()
                .map(|op| op.operator.as_str())
                .collect::<Vec<_>>(),
            ["q", "cm", "Do", "Q"]
        );
        let matrix = content.operations[1]
            .operands
            .iter()
            .map(|value| value.as_float().unwrap())
            .collect();
        (media, matrix)
    }

    #[test]
    fn writes_oriented_rgb_pixels_and_image_sized_pages_without_metadata() {
        let pixels = vec![
            255, 0, 0, 0, 255, 0, 0, 0, 255, 255, 255, 255, 1, 2, 3, 4, 5, 6,
        ];
        let bytes = convert(
            vec![
                Image {
                    width: 2,
                    height: 3,
                    pixels: pixels.clone().into(),
                },
                image(3, 2),
            ],
            Options {
                size: Size::Image,
                landscape: true,
            },
        )
        .unwrap();
        let doc = Document::load_mem(&bytes).unwrap();
        let pages = doc.get_pages();
        assert_eq!(pages.len(), 2);
        assert_eq!(
            geometry(&doc, pages[&1]),
            (vec![0.0, 0.0, 2.0, 3.0], vec![2.0, 0.0, 0.0, 3.0, 0.0, 0.0])
        );
        assert_eq!(geometry(&doc, pages[&2]).0, vec![0.0, 0.0, 3.0, 2.0]);
        let page = doc.get_dictionary(pages[&1]).unwrap();
        let resources = page.get(b"Resources").unwrap().as_dict().unwrap();
        let id = resources
            .get(b"XObject")
            .unwrap()
            .as_dict()
            .unwrap()
            .get(b"Image")
            .unwrap()
            .as_reference()
            .unwrap();
        let stream = doc.get_object(id).unwrap().as_stream().unwrap();
        assert_eq!(
            stream.dict.get(b"Filter").unwrap().as_name().unwrap(),
            b"FlateDecode"
        );
        assert_eq!(
            stream.dict.get(b"ColorSpace").unwrap().as_name().unwrap(),
            b"DeviceRGB"
        );
        assert_eq!(stream.decompressed_content().unwrap(), pixels);
        assert!(!doc.trailer.has(b"Info"));
        assert!(!doc.catalog().unwrap().has(b"Metadata"));
    }

    #[test]
    fn fits_and_centers_without_cropping_on_fixed_paper() {
        for (size, landscape, expected) in [
            (Size::A4, false, (595.2756, 841.8898)),
            (Size::A4, true, (841.8898, 595.2756)),
            (Size::Letter, false, (612.0, 792.0)),
            (Size::Letter, true, (792.0, 612.0)),
        ] {
            let bytes = convert(vec![image(4, 2)], Options { size, landscape }).unwrap();
            let doc = Document::load_mem(&bytes).unwrap();
            let (media, matrix) = geometry(&doc, doc.get_pages()[&1]);
            assert!((media[2] - expected.0).abs() < 0.001);
            assert!((media[3] - expected.1).abs() < 0.001);
            assert!((matrix[0] / matrix[3] - 2.0).abs() < 0.001);
            assert!(matrix[0] <= media[2] && matrix[3] <= media[3]);
            assert!((matrix[4] * 2.0 + matrix[0] - media[2]).abs() < 0.001);
            assert!((matrix[5] * 2.0 + matrix[3] - media[3]).abs() < 0.001);
            assert!((matrix[0] - media[2]).abs() < 0.001 || (matrix[3] - media[3]).abs() < 0.001);
        }
    }

    #[test]
    fn flate_roundtrips_compressible_and_multiblock_incompressible_pixels() {
        let mut state = 0x1234_5678u32;
        let noisy: Vec<u8> = (0..120_000)
            .map(|_| {
                state ^= state << 13;
                state ^= state >> 17;
                state ^= state << 5;
                state as u8
            })
            .collect();
        for pixels in [vec![37; 120_000], noisy] {
            let stream = flate_stream(Stream::new(dictionary! {}, pixels.clone())).unwrap();
            assert_eq!(
                stream.dict.get(b"Filter").unwrap().as_name().unwrap(),
                b"FlateDecode"
            );
            assert_eq!(stream.decompressed_content().unwrap(), pixels);
            if pixels[0] == 37 {
                assert!(stream.content.len() < pixels.len() / 10);
            } else {
                assert!(stream.content.len() > pixels.len());
            }
        }
    }

    #[test]
    fn rejects_bad_buffers_and_individual_or_aggregate_limits() {
        let options = Options {
            size: Size::Image,
            landscape: false,
        };
        for (images, code, index) in [
            (vec![], Failure::Invalid, None),
            ((0..21).map(|_| image(1, 1)).collect(), Failure::Limit, None),
            (vec![image(0, 1)], Failure::Invalid, Some(0)),
            (
                vec![Image {
                    width: 2,
                    height: 2,
                    pixels: vec![0; 11].into(),
                }],
                Failure::Invalid,
                Some(0),
            ),
            (
                vec![Image {
                    width: u32::MAX,
                    height: u32::MAX,
                    pixels: vec![].into(),
                }],
                Failure::Limit,
                Some(0),
            ),
            (
                vec![image(4000, 2000), image(4000, 2000), image(1, 1)],
                Failure::Limit,
                Some(2),
            ),
            (vec![image(14_401, 1)], Failure::Limit, Some(0)),
        ] {
            let error = convert(images, options).unwrap_err();
            assert_eq!(error.code, code);
            assert_eq!(error.input_index, index);
        }
    }
}
