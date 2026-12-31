-- The MyEDU portal address moved: https://myedu.oshsu.kg/#/ (the old myedu2 address no longer works).
UPDATE verification_providers SET portal_url = 'https://myedu.oshsu.kg/#/' WHERE id = 'myedu_oshsu';
