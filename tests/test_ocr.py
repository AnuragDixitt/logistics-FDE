import unittest

from services.api import ocr

# A realistic block of OCR text from an Indian e-way bill / consignment note.
SAMPLE_TEXT = """
GST E-Way Bill
EWB No: 1234 5678 9012
Date: 14/06/2026
LR No: BLR-44821
Vehicle No: MH12AB1234
Consignor GSTIN: 27ABCDE1234F1Z5
Invoice No: INV-2026-0098
Total Value Rs 94,567.00
"""


class FieldExtractionTests(unittest.TestCase):
    def test_extracts_all_freight_fields_from_a_realistic_document(self) -> None:
        fields = ocr.extract_fields(SAMPLE_TEXT)
        self.assertEqual(fields["eway_bill"], "123456789012")
        self.assertEqual(fields["lr_number"], "BLR-44821")
        self.assertEqual(fields["vehicle_number"], "MH12AB1234")
        self.assertEqual(fields["gstin"], "27ABCDE1234F1Z5")
        self.assertEqual(fields["invoice_number"], "INV-2026-0098")
        self.assertEqual(fields["amount"], 94567)
        self.assertEqual(fields["document_date"], "14/06/2026")

    def test_handles_spaced_vehicle_plate_and_inr_symbol(self) -> None:
        fields = ocr.extract_fields("Truck MH 04 CD 5678 carrying goods worth INR 1,20,000")
        self.assertEqual(fields["vehicle_number"], "MH04CD5678")
        self.assertEqual(fields["amount"], 120000)

    def test_does_not_capture_label_words_as_identifiers(self) -> None:
        # "LR No" with no value must not yield "No" as the LR number.
        fields = ocr.extract_fields("Consignment LR No: pending")
        self.assertIsNone(fields["lr_number"])

    def test_empty_text_returns_all_none_with_stable_shape(self) -> None:
        fields = ocr.extract_fields("")
        self.assertEqual(set(fields.keys()), set(ocr._FIELD_KEYS))
        self.assertTrue(all(value is None for value in fields.values()))
        self.assertEqual(ocr.extract_fields(None)["eway_bill"], None)

    def test_picks_the_largest_amount_when_several_are_present(self) -> None:
        fields = ocr.extract_fields("Freight Rs 80,000 Waiting Rs 2,500 Total Rs 82,500")
        self.assertEqual(fields["amount"], 82500)


class SuggestReferenceTests(unittest.TestCase):
    def setUp(self) -> None:
        self.fields = ocr.extract_fields(SAMPLE_TEXT)

    def test_suggestion_is_document_type_aware(self) -> None:
        self.assertEqual(ocr.suggest_reference("E-way bill", self.fields), "123456789012")
        self.assertEqual(ocr.suggest_reference("POD", self.fields), "BLR-44821")
        self.assertEqual(ocr.suggest_reference("Invoice", self.fields), "INV-2026-0098")
        self.assertEqual(ocr.suggest_reference("Waiting proof", self.fields), "MH12AB1234")

    def test_falls_back_to_any_identifier_for_unknown_document(self) -> None:
        self.assertEqual(ocr.suggest_reference("Mystery doc", self.fields), "123456789012")

    def test_returns_none_when_no_identifiers_found(self) -> None:
        self.assertIsNone(ocr.suggest_reference("POD", ocr.extract_fields("no useful data here")))


if __name__ == "__main__":
    unittest.main()
