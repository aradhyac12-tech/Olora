DELETE FROM integrity_signals WHERE kind = 'chip_changed';
ALTER TABLE integrity_signals DROP CONSTRAINT integrity_signals_kind_check;
ALTER TABLE integrity_signals ADD CONSTRAINT integrity_signals_kind_check CHECK (kind IN ('same_photo_file','similar_photo','document_on_other_account','repeated_failures','replayed_picture','photo_changed_after_check','virtual_camera'));
DROP TABLE chip_trust; DROP TABLE chip_trust_lists;
