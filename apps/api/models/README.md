Model files for `src/vision/worker.ts`. Their SHA-256 is in `models.json` and checked before use. Licences are beside them.

- `face_detection_yunet_2023mar_320.onnx`: OpenCV Zoo, `face_detection_yunet_2023mar.onnx` (MIT). Changed here: the declared input is 320 x 320 instead of 640 x 640 and the output sizes follow. Weights are untouched. This cuts time to a quarter.
- `face_recognition_sface_2021dec_int8.onnx`: OpenCV Zoo (Apache-2.0), unchanged.
- `ocrb_int.traineddata`: Shreeshrii/tessdata_ocrb (Apache-2.0), unchanged.
- `eng_fast.traineddata`: tesseract-ocr/tessdata_fast, `eng` (Apache-2.0, same licence text as `LICENSE.sface.txt`), unchanged. Reads the printed text beside the lines.

Details, measurements and limits: `docs/TRUST_CHECKS.md`.
