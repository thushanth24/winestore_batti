-- WineStore (Bar New) supplier mapping from NEW PALACE 1 (1).xlsx.
-- Shopping Bag (BAG-50) and Box (BOX) are excluded.
-- The workbook spelling PERICELY maps to PERICEYL.
-- Run this entire DO statement together in the Supabase SQL Editor.

DO $supplier_mapping$
DECLARE
  product_mappings jsonb;
  dcsl_name text := 'DCSL';
  mismatched_sku text;
  mapped_count integer;
  changed_count integer;
BEGIN
  -- Roll back promptly if a live transaction holds a lock this script needs.
  PERFORM set_config('lock_timeout', '2s', true);

  -- Reuse the existing dscl record if there is no canonical DCSL row.
  IF EXISTS (SELECT 1 FROM public.suppliers WHERE lower(btrim(name)) = 'dscl')
    AND NOT EXISTS (SELECT 1 FROM public.suppliers WHERE lower(btrim(name)) = 'dcsl')
  THEN
    dcsl_name := 'dscl';
  END IF;

  SELECT jsonb_agg(jsonb_build_object(
    'product_id', source.product_id,
    'sku', source.sku,
    'supplier_name', CASE WHEN source.supplier_name = 'DCSL' THEN dcsl_name ELSE source.supplier_name END
  ))
  INTO product_mappings
  FROM (VALUES
    ('9f088094-e15e-4ef6-8c28-cd87b341d6ad', '001', 'DCSL'),
    ('c174450f-4ea3-47cd-a7c8-c75e60a4e8e8', '002', 'DCSL'),
    ('1e55e4df-7ade-491a-a7a6-e61cddac3600', '003', 'DCSL'),
    ('dc36ca37-1309-4275-ae88-8b21b9ae5119', '008', 'DCSL'),
    ('27191bbc-b737-4ffa-a905-363c4b33e7c9', '009', 'DCSL'),
    ('4290ffff-7069-4ddc-af0a-8f9e2bf38f0a', '0091', 'DCSL'),
    ('87f252f9-2f01-4eaa-a740-49a6e81392e4', '009922', 'DCSL'),
    ('6da31e30-ff05-4b6e-af38-4fd0275a27f7', '009923', 'LUXURY BRANDS'),
    ('12acda7e-8b42-43e7-9638-5ef96e81d907', '009924', 'ROCKLAND'),
    ('6bfcfb2f-8872-464a-b2f2-056d9fb7a36b', '009925', 'LUXURY BRANDS'),
    ('3edc449d-2841-433b-a162-d07935a6bfac', '009926', 'DCSL'),
    ('ebb8a4e7-f469-4aa8-bcac-0ad00ba564de', '009927', 'DCSL'),
    ('c8ee09ab-50d8-4236-b5e8-d7c9587e80b6', '010', 'DCSL'),
    ('48173a34-1f7b-4ba3-9959-1a47326a5db9', '01000', 'IDL'),
    ('4f42782a-1834-4e79-871c-dddde8d9f93c', '010002', 'IDL'),
    ('2dc15324-d3bc-497f-b114-fedc4cb45440', '010003', 'IDL'),
    ('8604a986-cf9e-415f-bf8a-a1c45d280f96', '01002', 'LUXURY BRANDS'),
    ('c8044869-c0b4-43bc-ba72-7aa593b39c7d', '01003', 'ROCKLAND'),
    ('75ba79ce-7217-4c67-8ab9-feeefbf3592c', '01004', 'ROCKLAND'),
    ('637c1889-666c-4b94-9532-852ceb957237', '01006', 'PERICEYL'),
    ('e720409f-af3d-4025-90db-235958d077dc', '01007', 'LUXURY BRANDS'),
    ('faf43ca0-6849-4bc7-9cc5-96ab88a18782', '01009', 'LUXURY BRANDS'),
    ('c50ca043-e46b-46f6-9988-41d10c49b9d2', '010091', 'LUXURY BRANDS'),
    ('22286d20-ac1e-441c-9b03-b7c8d98af9f8', '010094', 'UVAGLEN'),
    ('f1de8fd2-29e7-4368-9079-d28402869fea', '010095', 'IDL'),
    ('5133f636-53ab-46c2-b634-abd9e1807af1', '01010', 'IDL'),
    ('de9ec749-1596-4ed0-a6ad-dffc97985276', '01011', 'ROCKLAND'),
    ('1292b3a7-afbb-42ed-ace6-9d713a907c3c', '01012', 'ROCKLAND'),
    ('802a3672-877e-4330-8678-b8f01be6fb9d', '01014', 'PERICEYL'),
    ('29a50c4b-1a7f-458a-8cf2-e5abf0939d9c', '01020', 'IDL'),
    ('47ae22fd-66a6-4373-8e99-b5cadb76e3cd', '010201', 'ROCKLAND'),
    ('61efb116-ee64-4987-a2d0-defc9b17082c', '01022', 'ROCKLAND'),
    ('c379d48b-c66a-40e2-815b-9a74b3392b4a', '010293', 'ROCKLAND'),
    ('4305f77e-0e26-456b-b00e-05cca33aecd3', '01030', 'IDL'),
    ('0e96ec5d-4058-4b0a-9107-5b0c56249991', '010301', 'IDL'),
    ('ce3ebeeb-291d-48f0-9dc7-e7035a8913b3', '01031', 'PERICEYL'),
    ('f27dd72a-f928-4ebd-9e68-127a584f20ef', '01032', 'PERICEYL'),
    ('ba5a619d-0ea2-4da1-be85-775e9efa7e96', '01033', 'PERICEYL'),
    ('acd6e1df-74cf-4e25-9032-05ed3792530b', '01035', 'ROCKLAND'),
    ('4cd720bf-a5ea-4f32-86bc-2fb7a9ff6847', '010361', 'SIGNATURE CEYLON'),
    ('d91fa8bf-8e73-4504-b159-57c39e5a1c7e', '0103611', 'IDL'),
    ('8e6fa37f-601c-4b1e-9689-8cb3bb095345', '0103612', 'ROCKLAND'),
    ('39eb4dc5-f021-47f9-86d1-f99720b9cb01', '01040', 'IDL'),
    ('5d4e6b14-f338-4799-8a92-9c21b53804a7', '010401', 'IDL'),
    ('c54d0f3c-6abe-4899-936f-38861c9aef0e', '01041', 'PERICEYL'),
    ('0acbfecf-2c19-4ec4-8f30-86fd1f38f443', '01042', 'PERICEYL'),
    ('280df4d2-9d0a-42b2-8c7f-f661a97cb422', '01043', 'ROCKLAND'),
    ('e6de319b-1247-4978-939b-425bf91b02f0', '01045', 'ROCKLAND'),
    ('07caa63a-949e-4694-8b1f-9be3b98de040', '01050', 'DCSL'),
    ('76006460-7bcb-492b-bc03-74ca22c5db49', '01051', 'PERICEYL'),
    ('1ed254ba-dd1d-49ad-af75-b98a8895e573', '010511', 'IDL'),
    ('bff718b0-6b07-4d11-a688-34789021434a', '01052', 'ROCKLAND'),
    ('3cca7e2b-80e1-40a1-ae82-c37a939cb677', '01053', 'ROCKLAND'),
    ('5512aa24-419b-4220-be4d-2ac3a6ba261d', '01054', 'ROCKLAND'),
    ('51bdc21c-70e7-43b0-a6e3-b5087b44aa75', '010569', 'SIGNATURE CEYLON'),
    ('4cc89e1b-1813-4122-ac9a-d3417c23750e', '010571', 'SIGNATURE CEYLON'),
    ('05ca7eae-110b-468a-b5e2-1da10834e934', '010572', 'SIGNATURE CEYLON'),
    ('6838b561-71e5-472f-8197-a67e8956bca6', '010573', 'LUXURY BRANDS'),
    ('f57309cd-fce5-4025-919a-0d935af52023', '010574', 'IDL'),
    ('13ae90d7-1d24-4e5e-a862-0e2068e77ebc', '010579', 'PERICEYL'),
    ('2db2da92-6aa9-4642-9910-f23272632c1d', '010585', 'ROCKLAND'),
    ('b037e42e-46d0-47c1-b229-bf70a74f9808', '010586', 'SIGNATURE CEYLON'),
    ('6b1c95d8-59c4-4535-be23-9ce36fee056a', '0105861', 'IDL'),
    ('886fa60d-c35c-499c-aec2-c3a430ae7845', '0105862', 'LUXURY BRANDS'),
    ('b0cc74d7-eb43-4bd6-b724-ba909b212e9e', '0105863', 'LUXURY BRANDS'),
    ('5d4f20f3-259e-4c73-a09a-481e5cf91fc8', '0105865', 'IDL'),
    ('5f3c617c-d925-4b23-8639-5667127410e8', '0105866', 'SIGNATURE CEYLON'),
    ('63591a5f-382b-4171-a77a-c321c55b249a', '0105867', 'LUXURY BRANDS'),
    ('6615922a-e666-4f1c-89c2-47daed82e0e0', '0105868', 'LUXURY BRANDS'),
    ('4981ea75-75f1-405c-bc18-4aee4e7eaa4c', '01058681', 'SIGNATURE CEYLON'),
    ('0df016aa-3b36-47e6-a879-909076663677', '010587', 'IDL'),
    ('1bcc0799-913e-455e-ab10-cfd2102195c8', '010691', 'SIGNATURE CEYLON'),
    ('fb08b234-a4ff-40a8-9002-8589a4168262', '01070', 'IDL'),
    ('a47caaba-52d1-4085-887a-8d3054fe1b0a', '01071', 'IDL'),
    ('6903067f-0442-4826-b0ed-98c42baa041e', '01072', 'ROCKLAND'),
    ('907b76a3-11e3-494b-91ac-485c4ead60b5', '01073', 'ROCKLAND'),
    ('6cb04da0-d40a-4a77-949b-9fb1c2da6d8c', '01074', 'IDL'),
    ('99f880e0-cebb-4413-9641-30a7af74d008', '01075', 'IDL'),
    ('674f905c-398e-4694-b047-05ce17565494', '01076', 'IDL'),
    ('d58957b1-46c6-4038-b03a-1b17357b7ab6', '01077', 'IDL'),
    ('4ca80f92-f0ab-40c1-a2e3-f61baf49c377', '01078', 'UVAGLEN'),
    ('a836a34f-3b52-4e79-b432-2d39e1b1af6d', '01080', 'IDL'),
    ('659b1cf3-6407-484b-8761-0af1f3463291', '01081', 'IDL'),
    ('11cfde5b-625b-4625-90e9-e3e5db594944', '01082', 'ROCKLAND'),
    ('fb800c0d-be64-4f27-ab2d-62402b3b5cef', '010821', 'ROCKLAND'),
    ('5960dfbc-25f0-4af2-8ec7-e3de3c2876e6', '01090', 'IDL'),
    ('8844ff96-0271-4956-b5c0-53bddcf530e8', '01091', 'IDL'),
    ('cdf6d51f-53ae-4416-912c-8ee3ef02d624', '011', 'DCSL'),
    ('92c2f53b-81f3-4e03-bf62-cba0fbc2fca5', '01100', 'IDL'),
    ('35de7313-bed2-4902-9d0c-813b0d2f4c3d', '011001', 'IDL'),
    ('9d487cb9-65b6-448e-9b25-3565383f236c', '01101', 'ROCKLAND'),
    ('dba61068-bae5-4b3b-9083-a079ad3c4116', '01102', 'ROCKLAND'),
    ('1c7eeb66-cda1-4ae9-abf1-47cbfbccf69e', '01103', 'IDL'),
    ('d7ab5afb-7fda-4268-bc20-0fdc194facb4', '01104', 'IDL'),
    ('324ebb60-89ff-4d39-a406-7a7082f7a4f9', '0111', 'DCSL'),
    ('9cf5edd6-bc3e-4960-91ec-326ac02e35d7', '01110', 'IDL'),
    ('13634583-1244-4900-ba8c-e89cdb430dfa', '011101', 'IDL'),
    ('42fd16d9-7fc0-4ebe-a142-9682c4d2e1d1', '01111', 'IDL'),
    ('e99a38f0-7e1d-49b6-8bb5-c782f00f070f', '01112', 'IDL'),
    ('e8013e24-8987-432c-8d7b-f12265633e8e', '01113', 'ROCKLAND'),
    ('43c51199-64aa-4b62-802c-43fd6a007acd', '01114', 'ROCKLAND'),
    ('6e71d035-5517-439c-bcc0-222103a341aa', '01120', 'IDL'),
    ('436dfc4c-a560-4fd6-a914-962d7055ac4f', '01130', 'IDL'),
    ('cb04f428-5ece-4f8b-827e-a78449ddf64b', '011301', 'IDL'),
    ('ac3dfc03-57de-40c2-b2bc-412ba4fab96d', '011302', 'IDL'),
    ('46d46f30-219e-429e-8e7d-2bc7775883f7', '011303', 'IDL'),
    ('5c69f0e9-dfdb-4f40-afb7-7080838d7b12', '01131', 'LUXURY BRANDS'),
    ('ed2101c9-4ad6-4eb3-b2a9-7053bff984f4', '01132', 'PERICEYL'),
    ('8d42087c-7de8-4930-a709-f0bfb1819dfb', '01133', 'IDL'),
    ('00be6875-e779-462f-a2af-7260ac74c91b', '01134', 'VA DISTILLERIES'),
    ('61c4e9f6-efdc-481b-adaf-d19d20541373', '01136', 'ROCKLAND'),
    ('42f32bb9-1423-4751-89fe-6dfbc08fea87', '01137', 'VA DISTILLERIES'),
    ('db5abb01-8264-4a54-9d55-521afaeeb2e5', '01138', 'ROCKLAND'),
    ('9d9745ca-5889-4eb5-813b-243308089cd6', '011392', 'VA DISTILLERIES'),
    ('e55b205f-34ba-4548-9b28-105a253a35f5', '0113921', 'IDL'),
    ('693a0c93-905a-4717-9296-7f3b35f8f9d2', '011393', 'UVAGLEN'),
    ('4071880f-2870-4cb5-a97d-c102bab90186', '011395', 'ROCKLAND'),
    ('f2240e99-596a-4835-81a0-1e8275c7d201', '011396', 'ROCKLAND'),
    ('d9bcf9e8-b2e1-4fbc-a3be-fa2b6606d4b6', '01140', 'IDL'),
    ('d491f7ad-5bf2-495e-9119-f182e3cbf22f', '011401', 'IDL'),
    ('1bd33181-89ac-4f8f-a122-52ea3695a5b4', '011402', 'IDL'),
    ('7e778de8-a11d-4366-824e-e5a7ae8d8ea7', '011403', 'IDL'),
    ('166f39d9-1e33-45e7-a73e-8b613729d622', '01141', 'PERICEYL'),
    ('0f7019b9-c15c-4d4e-b83b-16c637698ed7', '01143', 'IDL'),
    ('25ece5e1-8cc3-4872-b7c6-bc4b01e28c3f', '01144', 'VA DISTILLERIES'),
    ('3b0c74fc-c6ca-43db-aa27-33e915acfc3f', '01146', 'ROCKLAND'),
    ('5924c074-f89a-4fe4-a105-b75a6ab57465', '01147', 'ROCKLAND'),
    ('ac4b4154-4920-40e7-8dcc-f419a44eda06', '012', 'DCSL'),
    ('cd041444-f9f0-47ca-a769-25514cd91893', '013', 'DCSL'),
    ('da057a11-609c-407c-819c-e8547e1b2446', '014', 'DCSL'),
    ('c0c18661-9e8f-423a-b9cd-7712175c3036', '015', 'DCSL'),
    ('0154947e-4bbf-48b9-bb97-0d991ffd67fe', '016', 'DCSL'),
    ('3375a72f-7621-4b24-a4f0-83162c8721e3', '017', 'DCSL'),
    ('de3f7301-dec3-4943-be49-85caec7d679a', '018', 'DCSL'),
    ('15ab8053-0528-4df7-bb4f-bc6fccdc74a4', '019', 'DCSL'),
    ('d12af7a7-6bce-4633-91c9-d58f42bd2c79', '020', 'DCSL'),
    ('476b67a4-bb53-4782-a960-316ab332b659', '0206', 'DCSL'),
    ('c2234be4-57b1-465b-82ed-c32450d2976f', '021', 'PERICEYL'),
    ('328ce8ff-37d2-49f7-8eb4-a035d95b0775', '022', 'PERICEYL'),
    ('c07b0da0-ef35-4e49-8da7-a6f55ba1723f', '023', 'PERICEYL'),
    ('de95ba0b-0b64-490b-8d35-e0a9eeff0966', '025', 'HINGURANA'),
    ('b82aa56f-a5c6-48aa-8c27-dd16563dee1d', '026', 'HINGURANA'),
    ('d64cd42b-bbc9-4ff7-bb97-1096fdf9cf21', '027', 'HINGURANA'),
    ('ccd9cc75-18a2-4150-9f94-68885e35977a', '0281', 'IDL'),
    ('77aecbaa-165c-439b-9bf5-d5a0331f55dd', '029', 'IDL'),
    ('1650c296-1c5c-4eda-81ac-b372117ea650', '0291', 'IDL'),
    ('9cfb4056-c278-4df5-a49a-558bc5d99e2c', '030', 'IDL'),
    ('ee24a13e-8859-4a65-b350-25ff49318290', '031', 'IDL'),
    ('de3b3824-a7c8-4f8d-8cbe-d7bf30dbb1c5', '032', 'IDL'),
    ('22ee46cf-8b06-4a6b-bf74-15cd57be4f03', '033', 'IDL'),
    ('8fbfab17-e107-4e01-9a72-c32557836e99', '034', 'IDL'),
    ('3cdeb120-ddf5-4116-b9cc-179ee3105768', '035', 'IDL'),
    ('5138750b-35da-401b-ac04-dca223580c0a', '036', 'IDL'),
    ('11d994e9-f727-423d-845e-9d1bb102ceac', '037', 'IDL'),
    ('42a6e439-08f3-46ab-887d-f399df289063', '038', 'IDL'),
    ('5d5d941b-91c0-481e-8bb0-b4716737cc2a', '039', 'IDL'),
    ('25c3a977-e135-48c5-a739-b811e0884852', '040', 'IDL'),
    ('6884e9d3-42c3-427e-a898-1b7329c34edb', '041', 'IDL'),
    ('6c56b052-8048-48af-90a9-403247e40e8a', '042', 'IDL'),
    ('b3d6af87-b2ed-42e3-b919-70f85f94cf9c', '043', 'IDL'),
    ('4d8cb7ad-e40d-4d75-9051-777fad5d114c', '044', 'IDL'),
    ('32be18d1-6d56-4f09-8a7d-a007e9ad7267', '045', 'IDL'),
    ('63bcc095-b173-4028-82cb-84f48b26b9c3', '046', 'IDL'),
    ('cc64e4cf-279c-43c7-bed0-807d7cae0c3f', '047', 'IDL'),
    ('380b2d6e-f1ae-411a-8b03-6818e67ebda0', '048', 'IDL'),
    ('b8b8fb0e-bda4-4b0c-ac68-04dd019e4fe9', '049', 'IDL'),
    ('62ad6057-f98e-49e5-948a-19d2658f9236', '050', 'IDL'),
    ('c31df282-cc81-49e5-8a90-0406f1c3b61d', '051', 'IDL'),
    ('9f9b2a4f-c037-4992-9fe8-16489896c72d', '052', 'IDL'),
    ('aaf3de3c-13d8-491c-b949-ce16a1fb877f', '053', 'IDL'),
    ('02cbb54d-d3f7-4ffb-a66b-bf69637bb868', '0531', 'IDL'),
    ('cbf8e6b0-44d1-42f8-bc48-a1b9d6c1429e', '0532', 'IDL'),
    ('368909d7-f916-4b48-abf9-52e2a2e8fd66', '0533', 'IDL'),
    ('40c05a5c-cd08-48de-984c-6711e34e7df3', '053941', 'IDL'),
    ('d837672b-eb2f-477e-aa3d-cd2e6e4a41b0', '05396', 'IDL'),
    ('d2a7c354-80d5-41f9-b71b-d21b9b557fb4', '05397', 'IDL'),
    ('c59a2cd6-d2ee-4ae1-9c42-fe692636888d', '05398', 'IDL'),
    ('97f3327f-b124-44ff-a537-808714457042', '05399', 'IDL'),
    ('8c233b71-1ad7-4df1-a76a-98525b6b2dbf', '054', 'VA DISTILLERIES'),
    ('16190848-4b00-4ff2-866c-31c8965ae79b', '055', 'VA DISTILLERIES'),
    ('968d443b-7f44-4190-8ae4-b635b21f0700', '056', 'VA DISTILLERIES'),
    ('b1ea722e-0b17-4ae4-b192-e3946cb78fc5', '0560', 'VA DISTILLERIES'),
    ('08112762-0ee7-4edb-9185-a9741a01b37c', '0562', 'VA DISTILLERIES'),
    ('05cd6392-36cb-4d2c-b078-e614d2140c90', '0563', 'VA DISTILLERIES'),
    ('d885fc63-2770-4764-8b96-a591c7c213d3', '0564', 'VA DISTILLERIES'),
    ('b9c6f07b-2182-4dc7-9430-7a2b9fe5f164', '0565', 'VA DISTILLERIES'),
    ('2eded9cf-7f82-4a68-a015-f7dca12a1f7f', '0567', 'VA DISTILLERIES'),
    ('4a794aaf-a1f8-4051-8e4a-88e9ff1d701d', '057', 'VA DISTILLERIES'),
    ('643c9a09-7b60-46ca-9ccc-a468d48d5930', '0571', 'VA DISTILLERIES'),
    ('8b939050-c3ff-44e6-8228-9379ce7b30af', '0572', 'VA DISTILLERIES'),
    ('05c851b6-6be6-4fd6-b664-763469adb0ba', '0702', 'ROCKLAND'),
    ('5a6e33dd-e6ae-4483-9153-57fa52ecc5f8', '07021', 'ROCKLAND'),
    ('7c2dcd30-522c-4f7e-b820-46095cf3384c', '0703', 'ROCKLAND'),
    ('58651147-e221-40f0-80f1-990027db01f0', '07031', 'ROCKLAND'),
    ('0a23b2ce-c46a-424e-8352-718eafa3581c', '0704', 'ROCKLAND'),
    ('e26ef38b-dec0-4e04-bb87-c86fb9034cf0', '0705', 'ROCKLAND'),
    ('24fe5e1d-9817-4703-9fe0-1b47e68c60a2', '07051', 'ROCKLAND'),
    ('2f97617f-a41e-4de5-b092-08d33ecfd580', '0708', 'ROCKLAND'),
    ('4349d3dc-f634-4f41-8061-8ee48d1ed298', '0709', 'ROCKLAND'),
    ('dd223101-7ce8-4166-bbbc-2340245a665f', '071', 'LION'),
    ('f128a136-5ed2-47bc-b660-5f775013eae7', '07111', 'ROCKLAND'),
    ('4ea18f85-bea2-4da6-93da-44b53b5f73cc', '07112', 'ROCKLAND'),
    ('3d045a26-11cf-4333-b0fd-5cc06edd57dc', '07113', 'ROCKLAND'),
    ('eb2443a2-519b-48f6-823b-65f84d157aaf', '07114', 'ROCKLAND'),
    ('8c9c837e-f781-4316-ad39-d593216e1162', '0711511', 'ROCKLAND'),
    ('43bfe2b7-f005-4c31-9108-50a5f051f9be', '071152', 'ROCKLAND'),
    ('7d1cfb72-057d-4570-b9d5-d6497904ed34', '071154', 'ROCKLAND'),
    ('371f62b8-b0e6-415a-8f58-c832ee69d767', '07117', 'ROCKLAND'),
    ('fc07773f-1a37-4468-bb37-1f4f666b673f', '0712', 'ROCKLAND'),
    ('e94321b9-910b-4212-bb02-25ea85675a71', '0713', 'ROCKLAND'),
    ('63bcca2e-4ba1-4e05-8668-82df93c16569', '0714', 'ROCKLAND'),
    ('3794d245-3efe-44af-8179-1465d0dd4ea2', '0720', 'ROYAL CASKS'),
    ('e5c884a9-2d58-4ac1-9431-fc189b77c2aa', '0721', 'ROYAL CASKS'),
    ('e0e0d576-ceb8-434b-b57f-c16227f068e2', '0722', 'ROYAL CASKS'),
    ('3b33461f-88d1-4ea1-b602-44fa4fb04f65', '073', 'LION'),
    ('4f74c36e-7484-444e-8258-2c78f9002564', '074', 'LION'),
    ('22e086f4-cb30-4311-be18-20fbef36f451', '075', 'LION'),
    ('5f8ae83b-e897-4f77-8a04-7902a783d9a0', '076', 'LION'),
    ('f6cff733-f993-4610-8706-806810c6790d', '0771', 'ROYAL CASKS'),
    ('9fd01d99-3a25-44fe-81da-32b110f5b67a', '07711', 'ROYAL CASKS'),
    ('44d18beb-d9ef-4b9d-ba7a-9137434becec', '0772', 'ROYAL CASKS'),
    ('fe2cd710-6e7f-49eb-bd4c-0dc73e7acdd2', '0773', 'LION'),
    ('2d9aaf7c-f6bc-49bd-bd08-a9123cb84546', '0774', 'LION'),
    ('d154aa88-989d-4ae0-8c99-0ce4b36db42d', '0775', 'LION'),
    ('4235b888-83f4-4afa-a144-a3848c1fcdc5', '0776', 'LION'),
    ('23140609-3c62-44c2-9fc4-dd9891f9f17d', '078', 'LION'),
    ('b07540f9-dfe8-4d5e-bd99-dd74361e0a01', '080', 'LION'),
    ('35565b51-e5d1-4823-b1aa-4360f50843ea', '081', 'LION'),
    ('8c410183-2067-491d-9295-c592efbe67ba', '082', 'LION'),
    ('f31f783a-d485-4959-9e80-2eea6a31c3dc', '084', 'LION'),
    ('fcec60ab-2c6d-4df9-b018-cf9beebe6680', '0842', 'LION'),
    ('0debceeb-b718-4112-b683-537a73f4d6ac', '0843', 'LION'),
    ('964babdd-cb58-4dd2-8f86-3e949235d98d', '0845', 'LION'),
    ('b0284841-693e-455e-a9c5-2b47966c97f6', '0846', 'LION'),
    ('20b1162b-330b-46c9-b3d3-17c6d925b056', '0847', 'LION'),
    ('002200ca-57cc-425f-9fd5-fd236430ceea', '08471', 'LION'),
    ('9c45eecd-af79-4a6a-94b9-66f1badc1f5c', '0849', 'LION'),
    ('a01b8611-d9b2-4dbf-ba14-b75cb96f376c', '0850', 'LION'),
    ('93d360b3-d1e7-414e-958f-aa4d46511229', '0851', 'LION'),
    ('70b4dc87-c9c0-4c1d-ba12-6f80ecc46b6c', '0853', 'SIGNATURE DISTILLERIES'),
    ('ec54ae5e-b006-4a97-a205-6c4b7ea1ebb3', '0854', 'SIGNATURE DISTILLERIES'),
    ('f5a3e370-5a11-47eb-bf1d-4bc1e6a208e3', '0856', 'SIGNATURE DISTILLERIES'),
    ('af777d4d-e712-4f76-bd03-1f2c4ffb66b2', '0857', 'SIGNATURE DISTILLERIES'),
    ('b58fd603-35ec-48fd-924b-d9e117a73b42', '0858', 'SIGNATURE DISTILLERIES'),
    ('42afe71e-5cc6-4d98-b567-34265cce1e9c', '08581', 'SIGNATURE DISTILLERIES'),
    ('ef8877f6-96f3-480e-a065-e69d0d90f79c', '0862', 'SIGNATURE DISTILLERIES'),
    ('8c51088e-bfc3-4e5b-9cb7-7f3cd7582630', '087', 'LION'),
    ('5086dc2a-0e92-4852-b385-9fd4969e2489', '088', 'LION'),
    ('67b2d571-25d9-4952-8851-e46b6874e917', '089', 'LION'),
    ('3ed0b426-0fc6-4ec5-93c1-58ed32301c75', '0914', 'LION'),
    ('dde987f9-bdd8-4d37-8445-01eaa3446c43', '092', 'DCSL BREWERIES'),
    ('12633d27-509d-4e80-ae6f-f30a544b516a', '0921', 'DCSL BREWERIES'),
    ('d99a2205-8010-4b17-80b6-f3f6457dec85', '0922', 'DCSL BREWERIES'),
    ('48dde910-943d-4342-9913-62f2819b4f12', '09222', 'DCSL BREWERIES'),
    ('60612941-0b46-43f2-b1af-8bc74895e96f', '093', 'DCSL BREWERIES'),
    ('f701c9f0-db5e-412a-a0bb-dfa534434ba3', '094', 'DCSL BREWERIES'),
    ('2b3ff6cf-4db4-4d43-b80a-b863d14ffdb3', '09402', 'DCSL BREWERIES'),
    ('7281e8ab-f5e2-4cd8-a140-38541391ffd2', '095', 'UVAGLEN'),
    ('83f7e111-4152-4ca3-a13b-3f088d3aeff7', '096', 'DCSL BREWERIES'),
    ('ae3e8080-7f92-42a2-b37e-fafe3432e117', '09611', 'UVAGLEN'),
    ('ec1d0af0-d12c-4ada-a072-0707bdfc0b80', '0963', 'DCSL BREWERIES'),
    ('32b7aea6-8fda-4cb9-bd69-08448a9dad92', '09632', 'DCSL BREWERIES'),
    ('5e0d4067-8e39-4839-8b46-4a2c45a22124', '09633', 'DCSL BREWERIES'),
    ('2b9e8982-fa9f-4a29-8459-2f8e98848417', '09641', 'DCSL BREWERIES'),
    ('fce6f628-1568-4d2e-9a4c-176020df3f5d', '096411', 'DCSL BREWERIES'),
    ('6e99e971-b80f-4e46-9825-608269e978e4', '09642', 'DCSL BREWERIES'),
    ('1216d67c-44e9-4aa6-8c1c-27eedd1cce68', '098', 'DCSL BREWERIES'),
    ('a7127656-0a69-4e71-a8d6-7cb0e3445c0a', '099', 'DCSL BREWERIES'),
    ('17131126-c037-4bf7-a06a-e47849896128', '0994', 'DCSL BREWERIES'),
    ('fc417366-97d2-43b4-b56b-ed439d923c4a', '09993', 'DCSL BREWERIES'),
    ('ac9df676-b11a-4f26-b717-65ab11427d28', '900001', 'SIGNATURE DISTILLERIES'),
    ('fdccc7f2-089f-44dc-8a50-cb20fcb0906a', '900002', 'SIGNATURE DISTILLERIES'),
    ('bcd2ddbf-cb15-419d-b720-349175b4dec1', '900003', 'UVAGLEN'),
    ('26174eb3-9592-478e-a89d-1a969edd43ca', '900004', 'DCSL BREWERIES'),
    ('30a68ed8-2214-4566-89db-a92ebe44c257', '900005', 'LION'),
    ('f78e838b-9721-48af-b73f-04d769f548e2', '900006', 'LION'),
    ('195b9e7c-f9f9-41e2-84b7-be81d8458e3c', '900007', 'DCSL'),
    ('285aa5d4-9fdb-44b2-886a-766ac6f41489', '900008', 'IDL'),
    ('63308e87-9548-4571-99a9-0af04a40a2db', '900009', 'LUXURY BRANDS')
  ) AS source(product_id, sku, supplier_name);

  IF jsonb_array_length(product_mappings) IS DISTINCT FROM 279 THEN
    RAISE EXCEPTION 'Expected 279 product supplier mappings';
  END IF;

  ALTER TABLE public.products
    ADD COLUMN IF NOT EXISTS supplier_id uuid REFERENCES public.suppliers(id);

  SELECT m.sku INTO mismatched_sku
  FROM jsonb_to_recordset(product_mappings) AS m(product_id uuid, sku text)
  LEFT JOIN public.products p ON p.id = m.product_id AND p.sku = m.sku
  WHERE p.id IS NULL
  ORDER BY m.sku
  LIMIT 1;

  IF FOUND THEN
    RAISE EXCEPTION 'Catalog product % is missing or has a different ID', mismatched_sku;
  END IF;

  INSERT INTO public.suppliers (name)
  SELECT DISTINCT m.supplier_name
  FROM jsonb_to_recordset(product_mappings) AS m(supplier_name text)
  ON CONFLICT (lower(btrim(name))) DO NOTHING;

  UPDATE public.products p
  SET supplier_id = s.id
  FROM jsonb_to_recordset(product_mappings) AS m(product_id uuid, sku text, supplier_name text)
  JOIN public.suppliers s ON lower(btrim(s.name)) = lower(btrim(m.supplier_name))
  WHERE p.id = m.product_id
    AND p.sku = m.sku
    AND p.supplier_id IS DISTINCT FROM s.id;

  GET DIAGNOSTICS changed_count = ROW_COUNT;

  SELECT count(DISTINCT p.id) INTO mapped_count
  FROM jsonb_to_recordset(product_mappings) AS m(product_id uuid, sku text, supplier_name text)
  JOIN public.products p ON p.id = m.product_id AND p.sku = m.sku
  JOIN public.suppliers s ON s.id = p.supplier_id
  WHERE lower(btrim(s.name)) = lower(btrim(m.supplier_name));

  IF mapped_count <> 279 THEN
    RAISE EXCEPTION 'Expected 279 linked products, found %', mapped_count;
  END IF;

  RAISE NOTICE 'Verified % product supplier links (% updated in this run)', mapped_count, changed_count;
END;
$supplier_mapping$;
