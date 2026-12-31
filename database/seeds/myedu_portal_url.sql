-- Points the MyEDU provider at the address OLOra members sign in on. Idempotent; not a migration. Run once on each database (staging first).
UPDATE verification_providers SET portal_url = 'https://myedu.oshsu.kg/#/' WHERE id = 'myedu_oshsu';
