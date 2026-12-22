/* eslint-env node */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  NATIVE_FORMATS,
  nativeDetectorFormats,
  zxingPossibleFormats,
} from './barcode-camera.js';

describe('barcode camera formats', () => {
  it('asks Chrome for every supported format, including ITF and 2D codes', () => {
    const supported = NATIVE_FORMATS.concat(['aztec']);
    const enabled = nativeDetectorFormats(supported);
    NATIVE_FORMATS.forEach((format) => {
      assert.equal(enabled.includes(format), true);
    });
    assert.equal(enabled.includes('aztec'), true);
    assert.deepEqual(nativeDetectorFormats([]), NATIVE_FORMATS);
  });

  it('configures ZXing with the same retail, case, and 2D coverage', () => {
    const BarcodeFormat = {
      UPC_A: 14,
      UPC_E: 15,
      EAN_13: 7,
      EAN_8: 6,
      CODE_128: 4,
      ITF: 8,
      CODE_39: 2,
      CODE_93: 3,
      CODABAR: 1,
      QR_CODE: 11,
      DATA_MATRIX: 5,
      PDF_417: 10,
    };
    const formats = zxingPossibleFormats(BarcodeFormat);
    assert.equal(formats.includes(BarcodeFormat.ITF), true);
    assert.equal(formats.includes(BarcodeFormat.QR_CODE), true);
    assert.equal(formats.includes(BarcodeFormat.DATA_MATRIX), true);
    assert.equal(formats.includes(BarcodeFormat.PDF_417), true);
    assert.equal(formats.length, 12);
  });
});
