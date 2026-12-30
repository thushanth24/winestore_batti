-- Source: 30.12.xlsx, Sheet1, Closing (column J), 30 December 2026.
-- Confirmed rules: retain negative quantities and round to the nearest whole unit.
-- Confirmed exclusions: 04, 05, 06, 07, G1, s20, E100 and E50.
-- Run this entire file in Supabase SQL Editor as the database owner for a preview.
-- Review unmatched rows before calling private.import_closing_stock_20261230(true).
-- The import records the closing balances as opening stock for 31 December.
CREATE SCHEMA IF NOT EXISTS private;

CREATE OR REPLACE FUNCTION private.import_closing_stock_20261230(p_apply boolean DEFAULT false)
RETURNS TABLE (
  import_mode text, source_row integer, source_ref text, source_product text,
  closing_quantity numeric, import_quantity integer, catalog_ref text,
  catalog_product text, previous_quantity integer, match_status text
)
LANGUAGE plpgsql SECURITY INVOKER
SET search_path = pg_catalog, public, pg_temp
SET lock_timeout = '5s'
AS $import$
DECLARE
  stage integer;
  blocked_count integer;
  changed_count integer;
  rule record;
  later_count bigint;
  import_actor uuid;
  bottle_entries integer := 0;
  excluded_rows constant integer[] := ARRAY[595, 598, 601, 604, 617, 630, 635, 636];
  backup_schema constant text := 'opening_stock_20261230_backup';
  closing_at constant timestamptz := TIMESTAMPTZ '2026-12-30 23:59:59.999999+05:30';
BEGIN
  DROP TABLE IF EXISTS pg_temp.closing_stock_source, pg_temp.closing_stock_catalog, pg_temp.closing_stock_matches,
    pg_temp.closing_stock_bottle_catalog, pg_temp.closing_stock_bottle_matches, pg_temp.closing_stock_bottle_totals;
  CREATE TEMP TABLE closing_stock_source (
    row_number integer PRIMARY KEY, item_ref text NOT NULL, description text NOT NULL,
    raw_quantity numeric NOT NULL, stock_quantity integer NOT NULL,
    name_key text NOT NULL, aliases text[] NOT NULL
  ) ON COMMIT DROP;
  INSERT INTO pg_temp.closing_stock_source
    (row_number, item_ref, description, raw_quantity, stock_quantity, name_key, aliases)
  SELECT input.row_number, input.item_ref, input.description, input.raw_quantity,
    round(input.raw_quantity)::integer, regexp_replace(lower(input.description), '[^a-z0-9]', '', 'g'), input.aliases
  FROM (VALUES
    (12, '001', 'DCSL EXTRA  SPECIAL (750ml)', 241, ARRAY['dcslextraspecialarrack750ml']::text[]),
    (13, '002', 'DCSL EXTRA  SPECIAL (375ml)', 301, ARRAY['dcslextraspecialarrack375ml', 'dcslextraspcialarrack375ml']::text[]),
    (14, '003', 'DCSL  EXTRA  SPECIAL(180ml)', 50.4, ARRAY['dcslextraspecialarrack180ml']::text[]),
    (15, '004', 'DCSL SPECIAL (750ML)', 0, ARRAY[]::text[]),
    (16, '005', 'DCSL SPECIAL (375 ml)', 0, ARRAY[]::text[]),
    (17, '006', 'DCSL SPECIAL (180ML)', 0, ARRAY[]::text[]),
    (18, '0071', 'DCSL ECONOMY PLUS (180ML)', 0, ARRAY[]::text[]),
    (19, '008', 'DCSL VSOA  PRE(750 ML)', 31, ARRAY[]::text[]),
    (20, '009', 'DCSL VSOA  PRE (375ML)', 15, ARRAY[]::text[]),
    (21, '0091', 'DCSL VSOA PRE (180ML)', 13, ARRAY[]::text[]),
    (22, '010', 'DCSL DDA (750 ml)', 18, ARRAY['ddarrack750ml']::text[]),
    (23, '011', 'DCSL DDA (375 ml)', 19, ARRAY['ddarrack375ml']::text[]),
    (24, '0111', 'DCSL DDA (180ML)', 14, ARRAY['ddarrack180ml']::text[]),
    (25, '012', 'DCSL OLD ARRACK (750ML)', 46, ARRAY[]::text[]),
    (26, '013', 'DCSL OLD ARRACK (375ML)', 37, ARRAY[]::text[]),
    (27, '014', 'DCSL OLD ARRACK (180ML)', 38, ARRAY[]::text[]),
    (28, '015', 'DCSL WHITE LABEL (750ML)', 32, ARRAY['dcslwhitelable750ml']::text[]),
    (29, '016', 'DCSL WHITE LABEL (375ML)', 22, ARRAY['dcslwhitelable375ml']::text[]),
    (30, '017', 'DCSL WHITE LABEL (180ML)', 78, ARRAY['dcslwhitelable180ml']::text[]),
    (31, '018', 'DCSL COCONUT ARR (750ML)', 10, ARRAY[]::text[]),
    (32, '019', 'DCSL COCONUT ARR (375ML)', 9, ARRAY[]::text[]),
    (33, '020', 'DCSL COCONUT ARR (180ML)', 58, ARRAY[]::text[]),
    (34, '0201', 'DCSL BLUE LABEL 750ML', 0, ARRAY[]::text[]),
    (35, '0202', 'DCSL BLUE LABEL 375ML', 0, ARRAY[]::text[]),
    (36, '0203', 'DCSL BLUE LABEL 180ML', 0, ARRAY[]::text[]),
    (37, '0206', 'DOUBLE BARREL 180ML', 62, ARRAY[]::text[]),
    (40, '021', 'PERICEYL BLACK OPAL (750ml)', 42, ARRAY['blackopal750ml']::text[]),
    (41, '022', 'PERICEYL BLACK OPAL (375ml)', 20, ARRAY['blackopal375ml']::text[]),
    (42, '023', 'PERICEYL BLACK OPAL (180ML)', 11, ARRAY['blackopal180ml']::text[]),
    (43, '024', 'PERICEYL MANGO (750ml)', 0, ARRAY[]::text[]),
    (44, '0241', 'TRIPLE BLUE (750ML)', 0, ARRAY[]::text[]),
    (45, '0242', 'TRIPLE BLUE (375ML)', 0, ARRAY[]::text[]),
    (46, '0243', 'TRIPLE BLUE (180ML)', 0, ARRAY[]::text[]),
    (49, '025', 'HINGURANA SPECIAL  (750ml)', 318.6, ARRAY[]::text[]),
    (50, '026', 'HINGURANA SPECIAL(375ml)', 324.8, ARRAY[]::text[]),
    (51, '027', 'HINGURANA SPECIAL (180ml)', 2117.6, ARRAY[]::text[]),
    (52, '0271', 'HINGURANA GAL ARRACK(180ml)', 0, ARRAY[]::text[]),
    (53, '0272', 'HINGURANA WHITE LABEL (180ml)', 0, ARRAY[]::text[]),
    (56, '028', 'IDL OLD RESERVE (750ml)', 0, ARRAY[]::text[]),
    (57, '0281', 'OLD RESERVE 750ML WITH CANI', 34, ARRAY[]::text[]),
    (58, '0282', 'OLD RESERVE 42%  750ML', 0, ARRAY[]::text[]),
    (59, '029', 'IDL OLD RESERVE  (375ml)', 19, ARRAY[]::text[]),
    (60, '0291', 'IDL OLD ARRACK WITH CARTON (750ML)', 5, ARRAY[]::text[]),
    (61, '0292', 'IDL OLD ARRACK (375ML)', 0, ARRAY[]::text[]),
    (62, '030', 'IDL BLACK LABEL (750ml)', 27, ARRAY[]::text[]),
    (63, '031', 'IDL BLACK LABEL (375ml)', 44, ARRAY[]::text[]),
    (64, '032', 'IDL BLACK LABEL (180ml)', 75, ARRAY[]::text[]),
    (65, '033', 'IDL WHITE LABEL (750ml)', 15, ARRAY[]::text[]),
    (66, '034', 'IDL WHITE LABEL (375ml)', 11, ARRAY[]::text[]),
    (67, '035', 'IDL WHITE LABEL (180ml)', 72, ARRAY[]::text[]),
    (68, '036', 'IDL BLUE SAPPHIRE (750ml)', 16, ARRAY['blueshapire750ml']::text[]),
    (69, '037', 'IDL BLUE SAPPHIRE (375ml)', 10, ARRAY['blueshapire375ml']::text[]),
    (70, '038', 'IDL BLUE SAPPHIRE (180ml)', 35, ARRAY['blueshapire180ml']::text[]),
    (71, '039', 'IDL WD ORIGINAL (750ml)', 31, ARRAY[]::text[]),
    (72, '040', 'IDL WD ORIGINAL (375ml)', 18, ARRAY[]::text[]),
    (73, '041', 'IDL WD ORIGINAL (180ml)', 39, ARRAY[]::text[]),
    (74, '042', 'IDL WD LEMON (750ml)', 27, ARRAY[]::text[]),
    (75, '043', 'IDL WD LEMON (375ml)', 19, ARRAY[]::text[]),
    (76, '044', 'IDL WD LEMON (180ml)', 41, ARRAY[]::text[]),
    (77, '045', 'IDL WD GREENAPPLE (750ml)', 14, ARRAY[]::text[]),
    (78, '046', 'IDL WD GREENAPPLE (375ml)', 22, ARRAY[]::text[]),
    (79, '047', 'IDL WD GREENAPPLE (180ml)', 43, ARRAY[]::text[]),
    (80, '048', 'IDL GREEN LABEL (750ml)', 19, ARRAY[]::text[]),
    (81, '049', 'IDL GREEN LABEL (375ml)', 11, ARRAY[]::text[]),
    (82, '050', 'IDL GREEN LABEL (180ml)', 32, ARRAY[]::text[]),
    (83, '051', 'IDL CLUB 7 (750ml)', 20, ARRAY[]::text[]),
    (84, '052', 'IDL CLUB 7 (375ml)', 20, ARRAY[]::text[]),
    (85, '053', 'IDL CLUB 7 (180ml)', 59, ARRAY[]::text[]),
    (86, '0531', 'IDL RED LABEL  750ML', 8, ARRAY[]::text[]),
    (87, '0532', 'IDL RED LABEL  375ML', 8, ARRAY[]::text[]),
    (88, '0533', 'IDL RED LABEL  180ML', 45, ARRAY[]::text[]),
    (89, '0534', 'IDL GOLD LABEL (750ML)', 0, ARRAY[]::text[]),
    (90, '05341', 'IDL GOLD LABEL (375ML)', 0, ARRAY[]::text[]),
    (91, '0535', 'IDL BLACK DIAMOND 750ML', 0, ARRAY[]::text[]),
    (92, '0537', 'IDL BLACK DIAMOND 180ML', 0, ARRAY[]::text[]),
    (93, '0538', 'IDL HERBIZA (750ML)', 0, ARRAY[]::text[]),
    (94, '0539', 'IDL HERBIZA (375ML)', 0, ARRAY[]::text[]),
    (95, '05391', 'IDL HERBIZA (180ML)', 0, ARRAY[]::text[]),
    (96, '05392', 'IDL POWER ARRACK 750ML', 0, ARRAY['powerarrack750ml']::text[]),
    (97, '05393', 'IDL POWER ARRACK 375ML', 0, ARRAY['powerarrack375ml']::text[]),
    (98, '05394', 'IDL POWER ARRACK 180ML', 0, ARRAY['powerarrack180ml']::text[]),
    (99, '053941', 'IDL APPLE ARACK 750ML', 4, ARRAY[]::text[]),
    (100, '05396', 'IDL APPLE ARRACK 375ML', 9, ARRAY[]::text[]),
    (101, '05397', 'IDL APPLE ARRACK 180ML', 46, ARRAY[]::text[]),
    (102, '05398', 'BULLET DARK ARRACK180ML', 42, ARRAY[]::text[]),
    (103, '05399', 'BULLET  WHITE ARRACK180ML', 50, ARRAY[]::text[]),
    (106, '054', 'VA BLACK (750ML)', 42, ARRAY[]::text[]),
    (107, '055', 'VA BLACK (375ML)', 35, ARRAY[]::text[]),
    (108, '056', 'VA BLACK (180ML)', 96, ARRAY[]::text[]),
    (109, '0560', 'VA WHITE APPLE 30.5% ?(180ML)', 214, ARRAY[]::text[]),
    (110, '0561', 'WHITE APPLE 34% (180ML)', 0, ARRAY[]::text[]),
    (111, '0562', 'VA GAL (750ML)', 47, ARRAY[]::text[]),
    (112, '0563', 'VA GAL (375ML)', 20, ARRAY[]::text[]),
    (113, '0564', 'VA GAL (180ML)', 440, ARRAY[]::text[]),
    (114, '0565', 'VA SONIC (750ML)', 13, ARRAY[]::text[]),
    (115, '0566', 'VA SONIC (375ML)', 0, ARRAY[]::text[]),
    (116, '0567', 'VA SONIC (180ML)', 580, ARRAY[]::text[]),
    (117, '0568', 'NORTH COAST PALMYRAH 750ML', 0, ARRAY[]::text[]),
    (118, '057', 'VA EXTRA SUPER ROUND 375ML', 11, ARRAY[]::text[]),
    (119, '0570', 'NORTH COAST PALMYRAH 180ML', 0, ARRAY[]::text[]),
    (120, '0571', 'VA  BOSS 180ML', 115, ARRAY[]::text[]),
    (121, '0572', 'VA EXTRA SUPER ROUND 750ML', 17, ARRAY[]::text[]),
    (122, '0574', 'VA EXTRA SUPER ROUND 180ML', 0, ARRAY[]::text[]),
    (125, '0702', 'VANTAGE EXTRA  ARRACK 750ML', 11, ARRAY[]::text[]),
    (126, '07021', 'VANTAGE EXTRA ARRACK 375ML', 4, ARRAY[]::text[]),
    (127, '0703', 'VAT 9 SPECIAL RESERVE  (750ML)', 5, ARRAY[]::text[]),
    (128, '07031', 'VAT 9 RESERVE (375ML)', 5, ARRAY[]::text[]),
    (129, '0704', 'GOVENORS CHOICE 750ML', 6, ARRAY['governorchoice750ml']::text[]),
    (130, '0705', 'GOVENORS CHOICE 375ML', 47, ARRAY['governorchoice375ml']::text[]),
    (131, '07051', 'GOVENORS CHOICE 180ML', 47, ARRAY['governorchoice180ml']::text[]),
    (132, '0706', 'THREE STAR BLUE ARRACK 180ML', 0, ARRAY[]::text[]),
    (133, '0707', 'THREE STAR ARRACK 750ML', 0, ARRAY[]::text[]),
    (134, '0708', 'ROCK OLD ARRACK EXTRA (750)', 1, ARRAY[]::text[]),
    (135, '07081', 'EXTRA STRONG (375ML)', 0, ARRAY[]::text[]),
    (136, '070811', 'ROCKLAND OLD ARRACK  EXTRA 180ML', 0, ARRAY[]::text[]),
    (137, '0709', 'ROCKLAND DDA (750)', 4, ARRAY[]::text[]),
    (138, '07091', 'ROCKLAND DDA (375ML)', 0, ARRAY[]::text[]),
    (139, '07111', 'NAVY SEAL WHITE ARRACK 750ML', 38, ARRAY[]::text[]),
    (140, '07112', 'NAVY SEAL WHITE ARRACK 375ML', 35, ARRAY[]::text[]),
    (141, '07113', 'NAVY SEAL WHITE ARRACK 180ML', 256, ARRAY[]::text[]),
    (142, '07114', 'ES EXTRA SPECIAL ARRACK (750ML)', 26, ARRAY[]::text[]),
    (143, '07115', 'ES EXTRA SPECIAL ARRACK (375ML)', 0, ARRAY[]::text[]),
    (144, '071151', 'ES EXTRA SPECIAL ARRACK (180ML)', 0, ARRAY[]::text[]),
    (145, '0711511', 'ES EXTRA WHITE ARRACK 750ML', 5, ARRAY[]::text[]),
    (146, '07115111', 'ES EXTRA WHITE ARRACK 375ML', 0, ARRAY[]::text[]),
    (147, '0711512', 'ES EXTRA WHITE ARRACK 180ML', 0, ARRAY[]::text[]),
    (148, '071152', 'ES NATURAL SPICED ARRACK (750ML)', 4, ARRAY[]::text[]),
    (149, '071153', 'ES NATURAL SPICED ARRACK (375ML)', 0, ARRAY[]::text[]),
    (150, '071154', 'ES NATURAL SPICED ARRACK (180ML)', 12, ARRAY[]::text[]),
    (151, '07117', 'ROCKLAN OLD ARRACK ORIGINAL 750ML', 1, ARRAY[]::text[]),
    (152, '07118', 'ROCKLAND OLD ARRACK ORIGINAL 180ML', 0, ARRAY[]::text[]),
    (153, '0712', 'BLACK SUPERIOR ARRACK 750ML', 27, ARRAY[]::text[]),
    (154, '0713', 'BLACK SUPERIOR ARRACK 375ML', 2, ARRAY[]::text[]),
    (155, '0714', 'BLACK SUPERIOR ARRACK 180ML', 85, ARRAY[]::text[]),
    (156, '0715', 'PARADISE WHITE COCONUT 750ML', 0, ARRAY[]::text[]),
    (157, '0716', 'CROWN APPLE ARRACK 180ML', 0, ARRAY[]::text[]),
    (158, '0717', 'CROWN GREEN  APPLE ARRACK 180ML', 0, ARRAY[]::text[]),
    (159, '0718', 'CROWN WHITE LABEL .ARRACK 180ML', 0, ARRAY[]::text[]),
    (160, '0719', 'CROWN ORIGINAL ARRACK 180ML', 0, ARRAY[]::text[]),
    (161, '0720', 'CROWN SUPER BLEND ARRACK 180ML', 0, ARRAY[]::text[]),
    (164, '0720', 'WHITE APPLE 750ML', 16, ARRAY[]::text[]),
    (165, '0721', 'WHITE APPLE 375ML', 67, ARRAY[]::text[]),
    (166, '0722', 'WHITE APPLE 180ML', 539.77, ARRAY[]::text[]),
    (167, '0723', 'RICE GOLD ARRACK (750ML)', 0, ARRAY[]::text[]),
    (168, '0724', 'RICE GOLD ARRACK (375ML)', 0, ARRAY[]::text[]),
    (169, '0725', 'RICE GOLD ARRACK (180ML)', 0, ARRAY[]::text[]),
    (170, '0728', 'RICEL SPECIAL ARRACK 180ML', 0, ARRAY[]::text[]),
    (173, '0800', 'MENDIS OLD ARRACK  (750ml)', 0, ARRAY[]::text[]),
    (174, '0810', 'MENDIS OLD ARRACK (375ml)', 0, ARRAY[]::text[]),
    (175, '0811', 'MENDIS OLD ARRACK (180ml)', 0, ARRAY[]::text[]),
    (176, '08111', 'MENDIS GAL ARRACK (750ml)', 0, ARRAY[]::text[]),
    (177, '08112', 'MENDIS GAL ARRACK  (180ml)', 0, ARRAY[]::text[]),
    (178, '0812', 'MENDIS 305', 0, ARRAY[]::text[]),
    (179, '0813', 'MENDIS RED LABEL(750ml)', 0, ARRAY[]::text[]),
    (180, '0814', 'MENDIS RED LABEL (375ml)', 0, ARRAY[]::text[]),
    (181, '0815', 'MENDIS RED LABEL (180ml)', 0, ARRAY[]::text[]),
    (182, '0816', 'MENDIS WHITE ARRACK (750ml)', 0, ARRAY[]::text[]),
    (183, '0817', 'MENDIS WHITE ARRACK (375ml)', 0, ARRAY[]::text[]),
    (184, '0818', 'MENDIS WHITE ARRACK  (180ml)', 0, ARRAY[]::text[]),
    (185, '0819', 'MANGO ARRACK (750)', 0, ARRAY[]::text[]),
    (186, '0820', 'MANGO ARRACK (375ML)', 0, ARRAY[]::text[]),
    (187, '0821', 'MANGO ARRACK (180ML)', 0, ARRAY[]::text[]),
    (188, '0822', 'STREWBERRY ARRACK (750)', 0, ARRAY[]::text[]),
    (189, '0823', 'STRAWBERRY ARRACK (375ML)', 0, ARRAY[]::text[]),
    (190, '0824', 'STRAWBERRY ARRACK (180ML)', 0, ARRAY[]::text[]),
    (191, '0825', 'MENDIS GREEN APPLE ARRAK (750ML)', 0, ARRAY[]::text[]),
    (192, '0827', 'MENDIS GREEN APPLE ARRAK (180ML) 30.5%', 0, ARRAY[]::text[]),
    (193, '0828', 'BATTA SPECIAL ARRAK (180ML)', 0, ARRAY[]::text[]),
    (194, '0829', 'MENDIS SPECIAL ARRACK 180ML', 0, ARRAY[]::text[]),
    (195, '0830', 'MENDIS GOLD ARRACK 750ML', 0, ARRAY[]::text[]),
    (196, '0831', 'MENDIS GOLD ARRACK 375ML', 0, ARRAY[]::text[]),
    (197, '0832', 'MENDIS GOLD ARRACK 180ML', 0, ARRAY[]::text[]),
    (198, '0833', 'MENDIS BLACK ARRACK 750ML', 0, ARRAY[]::text[]),
    (199, '0834', 'MENDIS BLACK ARRACK 375ML', 0, ARRAY[]::text[]),
    (200, '0835', 'MENDIS EXTRA SPECIAL180ML', 0, ARRAY[]::text[]),
    (203, '0850', 'ACE SPECIAL ARRACK 180ML', 264, ARRAY[]::text[]),
    (204, '0851', 'KING SPECIAL ARRACK (180ML)', 70, ARRAY[]::text[]),
    (205, '0853', 'SIGNATURE WHITE ARRACK (180ML)', 55, ARRAY[]::text[]),
    (206, '0854', 'BLACK RESERVE ARRACK 750ML', 12, ARRAY[]::text[]),
    (207, '0856', 'BLACK RESERVE ARRACK 180ML', 286, ARRAY[]::text[]),
    (208, '0857', 'NAVY STRONG WHITE  ARRACK 750ML', 23, ARRAY[]::text[]),
    (209, '0858', 'NAVY STRONG WHITE ARRACK 375ML.', 22, ARRAY[]::text[]),
    (210, '08581', 'NAVY STRONG WHITE  ARRACK 180ML', 260, ARRAY[]::text[]),
    (211, '0859', 'CAPTAIN DAWSON ARRACK 750ML', 0, ARRAY[]::text[]),
    (212, '0860', 'SPLASH PREMIUM WHITE ARRACK 750ML', 0, ARRAY[]::text[]),
    (213, '0861', 'THE GENTLEMEN PREMIUM ARRACK 750ML', 0, ARRAY[]::text[]),
    (214, '0862', 'EXTRA SPECIAL BROWN ARRACK 180ML', 255, ARRAY[]::text[]),
    (217, '09001', 'ROYAL SPECIAL ARRACK 750ML', 0, ARRAY[]::text[]),
    (218, '09003', 'ROYAL SPECIAL ARRACK 180ML', 0, ARRAY[]::text[]),
    (219, '09006', 'ROYAL GREEN APPLE ARRACK 180ML', 0, ARRAY[]::text[]),
    (222, '09050', 'RANDENIGALA SPECIAL ARRACK 180ML', 0, ARRAY[]::text[]),
    (225, '09060', 'FINNLAND BEST VALUE ARRACK 180ML', 0, ARRAY[]::text[]),
    (226, '09061', 'FINNLAND SPECIAL ARRACK 750ML', 0, ARRAY[]::text[]),
    (227, '09063', 'FINNLAND SPECIAL ARRACK 180ML', 0, ARRAY[]::text[]),
    (230, '091', 'SYNERGY SUPER POWER 180ML', 0, ARRAY[]::text[]),
    (233, '095', 'UG VAT 6 ARRACK 750ML', 42, ARRAY[]::text[]),
    (234, '096', 'UG VAT 6 ARRACK 375ML', 22, ARRAY[]::text[]),
    (235, '09611', 'APPLE ARK 180ML', 175, ARRAY[]::text[]),
    (240, '0772', 'BREWZER SAKE 500ML', 281, ARRAY[]::text[]),
    (241, '0771', 'BREWZER   SAKE 625ML', 688, ARRAY[]::text[]),
    (244, '0914', 'BUDWAISER (330ML)', 0, ARRAY[]::text[]),
    (245, '0915', 'CORONA  EXTRA BEER (330ML)', 0, ARRAY[]::text[]),
    (248, '092', 'DCSL LARGER 625ML', 39, ARRAY[]::text[]),
    (249, '093', 'DCSL STRONG 625ML', 1, ARRAY[]::text[]),
    (250, '094', 'DCSL PREMIUM STRONG 625ML', 40, ARRAY[]::text[]),
    (251, '09401', 'ALIYA LAGER 625ML', 0, ARRAY[]::text[]),
    (252, '09402', 'ALIYA STRONG 625ML', 157, ARRAY[]::text[]),
    (255, '071', 'SPECIAL BREW (625ML)', 23, ARRAY[]::text[]),
    (256, '073', 'LION LAGER (625ml)', 77, ARRAY[]::text[]),
    (257, '074', 'STRONG BEER (625ml)', 156.8, ARRAY[]::text[]),
    (258, '075', 'LION STOUT (625ml)', 83, ARRAY[]::text[]),
    (259, '076', 'SANDO POWER (625ml)', 4, ARRAY[]::text[]),
    (260, '077', 'GRAND BLONDE (625ML)', 0, ARRAY[]::text[]),
    (261, '07711', 'CARLSBERG PILSNER (625ML)', 47, ARRAY[]::text[]),
    (262, '0772', 'THREE COINS LAGER (625ML)', -6, ARRAY[]::text[]),
    (263, '0773', 'GUINNESS (625ML)', 11, ARRAY['guiness625ml']::text[]),
    (264, '0774', 'CARLSBERG SMOOTH DRAUGHT 625ML', 14, ARRAY[]::text[]),
    (265, '0775', 'LION TRUEBORN 625ML', 109, ARRAY[]::text[]),
    (266, '0776', 'LION THAMBAPANNI 625ML', -1, ARRAY[]::text[]),
    (269, '0921', 'DCSL LARGER 500ML', 8, ARRAY['dcsllargercan500ml']::text[]),
    (270, '0922', 'DCSL STRONG 500ML', 1, ARRAY['dcslstrongcan500ml']::text[]),
    (271, '09221', 'ALIYA LAGER 500ML.', 0, ARRAY['aliyalargercan500ml']::text[]),
    (272, '09222', 'ALIYA STRONG 500ML', 210, ARRAY['aliyastrongcan500ml']::text[]),
    (275, '093', 'ANCHOR STORNG(625ML)', 0, ARRAY[]::text[]),
    (276, '0931', 'ANCHOR SMOOTH (625ML)', 0, ARRAY[]::text[]),
    (277, '094', 'BISON STRONG (625ml)', 123, ARRAY[]::text[]),
    (278, '0964', 'BARONS STRONG (625ML)', 0, ARRAY[]::text[]),
    (279, '09641', 'TIGER BLACK 625ML', 91, ARRAY[]::text[]),
    (280, '096411', 'TIGER ORIGINAL 625ML', 59, ARRAY[]::text[]),
    (281, '09642', 'HEINEKEN 625ML', 193, ARRAY['heinekan625ml']::text[]),
    (284, '07711', 'BREWZER SAKE 330ML', 1005, ARRAY[]::text[]),
    (287, '078', 'SPECIAL BREW (500ml)', 121, ARRAY[]::text[]),
    (288, '080', 'LION LAGER (500 ml)', 146, ARRAY[]::text[]),
    (289, '081', 'STRONG BEER (500 ml)', 326.8, ARRAY[]::text[]),
    (290, '082', 'LION STOUT (500ml)', 60, ARRAY[]::text[]),
    (291, '083', 'SANDO POWER (500ml)', 0, ARRAY[]::text[]),
    (292, '084', 'WILD APPLE BEER (500ml)', 49, ARRAY[]::text[]),
    (293, '0841', 'REGAE RUM 500ML', 0, ARRAY[]::text[]),
    (294, '0842', 'GINGER BLAST 500ML', 63, ARRAY[]::text[]),
    (295, '0843', 'CARLSBERG PILSNER (500ML)', 11, ARRAY[]::text[]),
    (296, '0844', 'GUINNESS (500ML)', 0, ARRAY['guiness500ml']::text[]),
    (297, '0845', 'CARLSBERG SMOOTH DRAUGHT 500ML', 58, ARRAY[]::text[]),
    (298, '0846', 'SOMERSBY APPLE 500ML', 16, ARRAY[]::text[]),
    (299, '0847', 'SOMERSBY BLACKBERRY 500ML', -19, ARRAY[]::text[]),
    (300, '08471', 'SOMERSBY MANGO & LIME 500ML', 44, ARRAY[]::text[]),
    (301, '0848', 'SPECIAL BREW BOTTLE 500ML', 0, ARRAY[]::text[]),
    (302, '0849', 'STRONG BEER BOTTLE 500ML', 154, ARRAY[]::text[]),
    (303, '0850', 'LION TRUEBORN 500ML', 46, ARRAY[]::text[]),
    (304, '0851', 'LION ICE NARANG 500ML', 59, ARRAY[]::text[]),
    (307, '095', 'ANCHOR STORNG(500ML)', 0, ARRAY[]::text[]),
    (308, '096', 'BISON STRONG (500ml)', 165, ARRAY[]::text[]),
    (309, '0961', 'BISON GOLD BLEND 500ML', 0, ARRAY[]::text[]),
    (310, '0962', 'ANCHOR SMOOTH 500 ML', 0, ARRAY[]::text[]),
    (311, '0963', 'TIGER BLACK (500ML)', 118, ARRAY[]::text[]),
    (312, '09631', 'TIGER ORIGINAL (500ML)', 0, ARRAY[]::text[]),
    (313, '09632', 'BISON BREEZE (500ML)', 220, ARRAY['bisonbreezecan500ml']::text[]),
    (314, '09633', 'HEINEKEN (500ML)', 246, ARRAY['heiniken500ml']::text[]),
    (315, '09634', 'BARON STRONG (500ML)', 0, ARRAY[]::text[]),
    (318, '09992', 'ALIYA LAGER 330ML', 0, ARRAY['aliyalargercan330ml']::text[]),
    (319, '09993', 'ALIYA STRONG 330ML', 224, ARRAY[]::text[]),
    (322, '085', 'SPECIAL BREW (330ml)', 0, ARRAY[]::text[]),
    (323, '086', 'CARLSBERG PILSNER (330ml)', 0, ARRAY[]::text[]),
    (324, '087', 'LION LAGER (330 ml)', 89, ARRAY[]::text[]),
    (325, '088', 'STRONG BEER (330ml)', 357, ARRAY[]::text[]),
    (326, '089', 'LION STOUT (330ml)', 52, ARRAY[]::text[]),
    (327, '0911', 'WILD APPLE BOTTLE (330ml)', 0, ARRAY[]::text[]),
    (328, '09111', 'WILD APPLE BEER (330ml)', 0, ARRAY[]::text[]),
    (329, '0912', 'APPLE CIDER (330ML)', 0, ARRAY[]::text[]),
    (330, '0913', 'GINGER BLAST 330ML BOTTLE', 0, ARRAY[]::text[]),
    (331, '0914', 'LION ICE 330ML', 14, ARRAY[]::text[]),
    (334, '0941', 'ANCHOR SMOOTH 330ML', 0, ARRAY[]::text[]),
    (335, '097', 'ANCHOR STORNG(330ML)', 0, ARRAY[]::text[]),
    (336, '098', 'BISON STRONG (330ml)', 79, ARRAY[]::text[]),
    (337, '099', 'TIGER CRYSTAL (330ML)', 78, ARRAY[]::text[]),
    (338, '0991', 'BISON STOUT (330ML)', 0, ARRAY[]::text[]),
    (339, '0992', 'HEINEKEN CAN (330ML)', 0, ARRAY[]::text[]),
    (340, '0993', 'HEINEKEN BOTTLE (330ML)', 0, ARRAY[]::text[]),
    (341, '0994', 'TIGER BLACK 330ML', 79, ARRAY[]::text[]),
    (342, '09991', 'TIGER CAN 330ML', 0, ARRAY[]::text[]),
    (345, '09112', 'LION LAGER BOTTLE(325ML)', 0, ARRAY[]::text[]),
    (346, '09113', 'LION ICE BOTTLE 330ML', 0, ARRAY[]::text[]),
    (351, '01128', 'KRALSKA  VODKA 1000ML', 0, ARRAY[]::text[]),
    (352, '011281', 'KRALSKA  RASP 1000ML', 0, ARRAY[]::text[]),
    (353, '011282', 'HUNTING LODGE VODKA 1L', 0, ARRAY[]::text[]),
    (354, '011283', 'KRALSKA ORANGE 1000ML', 0, ARRAY[]::text[]),
    (355, '011284', 'KRALSKA STRAWBERRY 1000ML', 0, ARRAY[]::text[]),
    (358, '01129', 'DEUS VODKA 700ML', 0, ARRAY[]::text[]),
    (359, '011291', 'KRALSKA  VODKA 700ML', 0, ARRAY[]::text[]),
    (362, '01130', 'CELEBRATION VODKA (750ml)', 11, ARRAY[]::text[]),
    (363, '011301', 'CELEBRATION VODKA PINEAPPLE 750ML', 10, ARRAY[]::text[]),
    (364, '011302', 'CELEBRATION VODKA MANGO 750ML', 5, ARRAY[]::text[]),
    (365, '011303', 'CELEBRATION VODKA PASSIONFRUIT 750ML', 4, ARRAY[]::text[]),
    (366, '01131', 'SMIRNOV VODKA (750ML)', 21, ARRAY['smirnoffvodka750ml', 'smirnoffvodka750ml']::text[]),
    (367, '01132', 'PETROFF VODKA  (750ml)', 3, ARRAY[]::text[]),
    (368, '01133', 'ERISTOFF VODKA  (750ML)', 2, ARRAY[]::text[]),
    (369, '01134', 'KING  COCONUT VODKA 750ML', 16, ARRAY[]::text[]),
    (370, '01135', 'ABSOLUTE VODKA BLUE(750ML)', 0, ARRAY[]::text[]),
    (371, '01136', 'KEROFF VODKA (750ML)', 4, ARRAY[]::text[]),
    (372, '01137', 'ALL BLUE PREMIUM VODKA (750ML)', 17, ARRAY[]::text[]),
    (373, '01138', 'TWIST RASBERRY BURST 750ML', 17, ARRAY[]::text[]),
    (374, '01139', 'TWIST SPANISH LEMON 750ML', 0, ARRAY[]::text[]),
    (375, '011391', 'TWIST ENGLISH APPLE 750ML', 0, ARRAY[]::text[]),
    (376, '011392', 'RANGERS RESERVE VODKA 750ML', 8, ARRAY[]::text[]),
    (377, '011393', 'POYN VODKA 750ML', 10, ARRAY[]::text[]),
    (378, '011394', 'POYN VODKA - GREEN APPLE 750ML', 0, ARRAY[]::text[]),
    (379, '011395', 'KEROFF ESPRESSO VODKA 750ML', 6, ARRAY[]::text[]),
    (380, '011396', 'KEROFF NARANG VODKA 750ML', 4, ARRAY[]::text[]),
    (383, '01140', 'CELEBRATION VODKA  (375ml)', 4, ARRAY[]::text[]),
    (384, '011401', 'CELEBRATION VODKA PINEAPPLE 375ML', 6, ARRAY[]::text[]),
    (385, '011402', 'CELEBRATION VODKA MANGO 375ML', 6, ARRAY[]::text[]),
    (386, '011403', 'CELEBRATION VODKA PASSIONFRUIT 375ML', 3, ARRAY[]::text[]),
    (387, '01141', 'PETROFF VODKA  (375ml)', 5, ARRAY[]::text[]),
    (388, '01142', 'ABSOLUTE VODKA  (375ML)', 0, ARRAY[]::text[]),
    (389, '01143', 'ERISTOFF VODKA (375ML)', 3, ARRAY[]::text[]),
    (390, '01144', 'ALL BLUE PREMIUM 375ML.', 28, ARRAY[]::text[]),
    (391, '01145', 'TWIST RASBERRY BURST 375ML', 0, ARRAY[]::text[]),
    (392, '01146', 'ROCKLAND ROSKAA VODKA 375ML', 12, ARRAY[]::text[]),
    (393, '01147', 'KEROFF VODKA 375ML', 3, ARRAY[]::text[]),
    (396, '0113921', 'CELEBRATION WHITE VODKA 750ML', 13, ARRAY[]::text[]),
    (401, '00990', 'HUNTING LODGE WHISKY 1000ML', 0, ARRAY[]::text[]),
    (402, '00991', 'LAUDERS WHISKY 1000ML', 0, ARRAY[]::text[]),
    (403, '00992', 'SIR EDWARDS SCOTCH WHISKY 1000ML', 0, ARRAY[]::text[]),
    (404, '009921', 'PARKERS WHISKY (1000ML)', 0, ARRAY[]::text[]),
    (407, '009923', 'OLD PULTENEY (700ML)', 7, ARRAY[]::text[]),
    (408, '009924', 'KINCARDEN BLEN SCOTCH 700ML.', 8, ARRAY[]::text[]),
    (409, '009925', 'JW BLONDE 700ML', 6, ARRAY[]::text[]),
    (410, '009926', 'HANKEY BANNISTER 700ML', 18, ARRAY[]::text[]),
    (411, '009927', 'SPEYBURN 700ML', 2, ARRAY[]::text[]),
    (414, '01000', 'V&A  WHISKY (750ml)', 10, ARRAY['vawhiskey750ml']::text[]),
    (415, '010001', 'V&A WHISKY GOLD 750ML', 0, ARRAY[]::text[]),
    (416, '010002', 'V&A GOLD LABEL RESERVE 750ML', 12, ARRAY[]::text[]),
    (417, '010003', 'V & A CINNAMON WHISKY 750ML', 9, ARRAY[]::text[]),
    (418, '01001', 'TILLSIDER WHISKY (750ml)', 0, ARRAY['tillsiderwhiskey750ml']::text[]),
    (419, '01002', 'VAT 69 (750ml)', 11, ARRAY[]::text[]),
    (420, '01003', 'OLD KEG WHISKEY 750ML', 22, ARRAY[]::text[]),
    (421, '01004', 'OLD KEG WHISKEY DOUBLE 750ML', 18, ARRAY[]::text[]),
    (422, '01005', 'BLENDERS PRIDE 750ML', 0, ARRAY[]::text[]),
    (423, '01006', 'HOUSE OF TILBURY 750ML', 6, ARRAY[]::text[]),
    (424, '01007', 'JACK DANIEL WHISKY 750ML', 5, ARRAY[]::text[]),
    (425, '01008', '100 PIPERS 750ML', 0, ARRAY[]::text[]),
    (426, '01009', 'JW RED LABEL 750ML', 10, ARRAY[]::text[]),
    (427, '010091', 'JW BLACK LABEL 750ML', 11, ARRAY[]::text[]),
    (428, '010092', 'TEACHER (750ML)', 0, ARRAY[]::text[]),
    (429, '010093', 'GRANTS TRIPLE WOOD WHISHY 750ML', 0, ARRAY[]::text[]),
    (430, '010094', 'ISLAND STAG WHISKY 750ML', 7, ARRAY[]::text[]),
    (431, '010095', 'WILLIAM LAWSON WHISKY 750ML', 15, ARRAY[]::text[]),
    (434, '01010', 'V&A  WHISKY  (375ml)', 23, ARRAY['vawhiskey375ml']::text[]),
    (435, '01011', 'OLD KEG WHISKEY 375ML', 22, ARRAY[]::text[]),
    (436, '01012', 'OLD KEG WHISKEY DOUBLE 375ML', 19, ARRAY[]::text[]),
    (437, '01013', 'BLENDERS PRIDE 375ML', 0, ARRAY[]::text[]),
    (440, '010131', 'LAUDERS WHISKY 350ML', 0, ARRAY[]::text[]),
    (443, '01014', 'TILLSIDER 375ML', 6, ARRAY[]::text[]),
    (446, '01020', 'V&A  WHISKY (180ml)', 33, ARRAY[]::text[]),
    (447, '010201', 'OLD KEG WHISKY 180ML', 32, ARRAY[]::text[]),
    (448, '01021', 'BLENDERS PRIDE 180ML', 0, ARRAY[]::text[]),
    (449, '01022', 'OLD KEG WHISKY DOUBLE 180ML.', 22, ARRAY[]::text[]),
    (452, '009922', 'QUEEN SEAL WHISKY 1000ML', 5, ARRAY[]::text[]),
    (453, '009923', 'BLACK & WHITE WHISKY 1000ML', 18, ARRAY[]::text[]),
    (458, '01029', 'BEEHIVE BRANDY 1000ML', 0, ARRAY[]::text[]),
    (461, '010291', 'BEEHIVE BRANDY 700ML', 0, ARRAY[]::text[]),
    (462, '010292', 'NAPOLEAN (700ML)', 0, ARRAY[]::text[]),
    (463, '010293', 'ST REMY (700ML)', 4, ARRAY[]::text[]),
    (464, '010294', 'SAINT LOUIS (700ML)', 0, ARRAY[]::text[]),
    (467, '01030', 'RITZ BRANDY  (750ml)', 29, ARRAY[]::text[]),
    (468, '010301', 'RITZ CHERRY BRANDY 750ML', 11, ARRAY[]::text[]),
    (469, '01031', 'FRANKLIN BRANDY (750ml)', 10, ARRAY[]::text[]),
    (470, '01032', 'GALERIE BRANDY (750 ml)', 10, ARRAY[]::text[]),
    (471, '01033', 'GALERIE PREMIUM (750ml)', 10, ARRAY['galeriepremiumbrandy750ml']::text[]),
    (472, '01034', 'BARONS NAPOLEON (750ml)', 0, ARRAY[]::text[]),
    (473, '01035', 'HANAPPIER BRANDY 750ML', 22, ARRAY[]::text[]),
    (474, '01036', 'NAPOLEON FRANCH BRANDY (750ML)', 0, ARRAY[]::text[]),
    (475, '010361', 'RASTIGNAC COGNAC 750ML', 4, ARRAY[]::text[]),
    (476, '0103611', 'CAVALIER BRANDY 750ML', 10, ARRAY[]::text[]),
    (477, '0103612', 'LA MER BRANDY 750ML', 8, ARRAY[]::text[]),
    (480, '01037', 'NAPOLEON FRANCH BRANDY (375ML)', 0, ARRAY[]::text[]),
    (481, '01040', 'RITZ BRANDY  (375ml)', 29, ARRAY[]::text[]),
    (482, '010401', 'RITZ CHERRY BRANDY (375ML)', 7, ARRAY[]::text[]),
    (483, '01041', 'FRANKLIN BRANDY (375ml)', 2, ARRAY[]::text[]),
    (484, '01042', 'GALERIE BRANDY(375 ml)', 13, ARRAY[]::text[]),
    (485, '01043', 'HANAPPIER BRANDY 375ML', 13, ARRAY[]::text[]),
    (486, '01044', 'BARONS NAPOLEON 375ML', 0, ARRAY[]::text[]),
    (487, '01045', 'LA MER BRANDY 375ML', 6, ARRAY[]::text[]),
    (490, '01050', 'RITZ BRANDY (180ml)', 34, ARRAY[]::text[]),
    (491, '01051', 'FRANKLIN BRANDY (180ml)', 10, ARRAY[]::text[]),
    (492, '01052', 'HANAPPIER BRANDY 180ML', 34, ARRAY[]::text[]),
    (493, '01053', 'LA MER BRANDY 180ML', 17, ARRAY[]::text[]),
    (498, '01050', 'WINCARNIS (750 ml)', 19, ARRAY[]::text[]),
    (499, '01051', 'SPICE ISLAND (750ml)', 0, ARRAY[]::text[]),
    (500, '010511', 'SANTA HELANA VERIETAL 750ML', 21, ARRAY[]::text[]),
    (501, '01052', 'JACOB SHIRAZ (750ml)', 0, ARRAY[]::text[]),
    (502, '010521', 'JACOBS  CABERNAT 750ML', 0, ARRAY[]::text[]),
    (503, '01053', 'BOONES WINE (750ML)', 0, ARRAY[]::text[]),
    (504, '01054', 'TOCORNAL RED WINE(750)', 11, ARRAY[]::text[]),
    (505, '01055', 'TOCORNAL WHITE WINE(750)', 0, ARRAY[]::text[]),
    (506, '01056', 'GOSSIPS WHITE WINE 750ML', 0, ARRAY[]::text[]),
    (507, '010569', 'GOLDEN TRAIL WHITE 750ML', 23, ARRAY[]::text[]),
    (508, '01057', 'GOSSIPS RED WINE 750ML', 0, ARRAY[]::text[]),
    (509, '010571', 'PETIT WHITE WINE 750', 14, ARRAY[]::text[]),
    (510, '010572', 'PETIT RED WINE 750ML', 11, ARRAY[]::text[]),
    (511, '010573', 'PREMIO RED WINE 750ML', 14, ARRAY[]::text[]),
    (512, '010574', 'MARTINI ROSSO (750ML)', 5, ARRAY[]::text[]),
    (513, '010575', 'MARTINI BIANCO (750ML)', 0, ARRAY[]::text[]),
    (514, '0105751', 'MARTINI FIERO (750ML)', 0, ARRAY[]::text[]),
    (515, '0105752', 'MARTINI EXTRA DRY(750ML)', 0, ARRAY[]::text[]),
    (516, '010576', 'TERRA  ANDINA  MERLOT (750ML)', 0, ARRAY[]::text[]),
    (517, '010577', 'BODEGAS CAB SAUV (750ML)', 0, ARRAY[]::text[]),
    (518, '010578', 'CAPE DREAMS SHIRAZ (750ML)', 0, ARRAY[]::text[]),
    (519, '010579', 'PASSION POP', 5, ARRAY[]::text[]),
    (520, '010580', 'SOMERTON SHZ MERLOT (750ML)', 0, ARRAY[]::text[]),
    (521, '010581', 'VERDEJC (750ML)', 0, ARRAY[]::text[]),
    (522, '010583', 'THIS MERLOT NEEDS YOU (750ML)', 0, ARRAY[]::text[]),
    (523, '010584', 'EL BLANCO (750ML)', 0, ARRAY[]::text[]),
    (524, '010585', 'EL ROJO (750ML)', 11, ARRAY[]::text[]),
    (525, '010586', 'WEAVER SWEET (750ML)', 1, ARRAY[]::text[]),
    (526, '0105861', 'VALDOURO RUBY PORT (750ML)', 12, ARRAY[]::text[]),
    (527, '0105862', 'EL SOTILLO RED WINE 750ML', 23, ARRAY[]::text[]),
    (528, '0105863', 'EL SOTILLO BLANCO 750ML', 5, ARRAY[]::text[]),
    (529, '0105864', 'JAM JAR SWEET SHIRAZ 750ML', 0, ARRAY[]::text[]),
    (530, '0105865', 'CAMPANA TINTO 750ML', 5, ARRAY[]::text[]),
    (531, '0105866', 'ALAIN CARBERNET 750ML', 3, ARRAY[]::text[]),
    (532, '0105867', 'DON SIMON - ROSADO (750ML)', 10, ARRAY[]::text[]),
    (533, '0105868', 'DON SIMON TEMRANILLO - ROSADO (750ML)', 101, ARRAY[]::text[]),
    (534, '01058681', 'QUINCE ROYALTY 750ML', 28, ARRAY[]::text[]),
    (537, '010587', 'PENGVINO (1000ML)', 12, ARRAY[]::text[]),
    (540, '01060', 'JACOBS CREEK (375ml)', 0, ARRAY[]::text[]),
    (545, '01069', 'GREENALLS DRY GIN 1000ML', 0, ARRAY[]::text[]),
    (546, '010691', 'KRALSKA DRY GIN 1000ML', 2, ARRAY[]::text[]),
    (549, '01070', 'ASCOT LEMON GIN (750ml)', 26, ARRAY[]::text[]),
    (550, '01071', 'ASCOT DRY GIN (750ml)', 21, ARRAY[]::text[]),
    (551, '01072', 'ROCKLAND LEMON GIN 750ML', 9, ARRAY[]::text[]),
    (552, '01073', 'ROCKLAND DRY GIN 750ML', 7, ARRAY[]::text[]),
    (553, '01074', 'ASCOT PINK GIN (750ML)', 7, ARRAY[]::text[]),
    (554, '01075', 'ASCOT ELDERFLOWER 750ML', 8, ARRAY['ascotregalelderflower750ml']::text[]),
    (555, '01076', 'ASCOT CITRUS SWIRL GIN (750ml)', 3, ARRAY[]::text[]),
    (556, '01077', 'ASCOT BLUEBERRY GIN (750ml)', 6, ARRAY[]::text[]),
    (557, '01078', 'PREMIUM MORPHO DRY GIN 750ML', 25, ARRAY[]::text[]),
    (560, '01080', 'ASCOT LEMON GIN (375ml)', 14, ARRAY[]::text[]),
    (561, '01081', 'ASCOT DRY GIN  (375ml)', 15, ARRAY[]::text[]),
    (562, '01082', 'ROCKLAND DRY GIN 375ML', 10, ARRAY[]::text[]),
    (563, '010821', 'ROCKLAND LEMON GIN 375ML', 8, ARRAY[]::text[]),
    (566, '01090', 'ASCOT LEMON GIN (180ml)', 37, ARRAY[]::text[]),
    (567, '01091', 'ASCOT DRY GIN (180ml)', 56, ARRAY[]::text[]),
    (568, '01092', 'ROCKLAND LEMON GIN (180ML)', 0, ARRAY[]::text[]),
    (569, '01093', 'ROCKLAND DRY GIN (180ML)', 0, ARRAY[]::text[]),
    (574, '01100', 'CALIPSO RED RUM (750ml)', 10, ARRAY[]::text[]),
    (575, '011001', 'CALIPSO WHITE RUM (750ML)', 14, ARRAY[]::text[]),
    (576, '01101', 'DARK RED RUM (750ml)', 8, ARRAY[]::text[]),
    (577, '01102', 'ROCKLAND WHITE RUM (750)', 5, ARRAY[]::text[]),
    (578, '01103', 'BACARDI WHITE RUM 750ML', 13, ARRAY[]::text[]),
    (579, '01104', 'BLACK BY BACARDI (750ML)', 10, ARRAY[]::text[]),
    (582, '01110', 'CALIPSO RED RUM (375ml)', 7, ARRAY[]::text[]),
    (583, '011101', 'CALIPSO WHITE RUM (375ml)', 5, ARRAY[]::text[]),
    (584, '01111', 'BLA CK BY BACARDI (375ML)', 10, ARRAY[]::text[]),
    (585, '01112', 'BACARDI WHITE RUM (375ML)', 6, ARRAY[]::text[]),
    (586, '01113', 'DARK RED RUM 375ML', 6, ARRAY[]::text[]),
    (587, '01114', 'ROCKLAND WHITE RUM 375ML', 3, ARRAY[]::text[]),
    (590, '01120', 'CALIPSO RED RUM (180ml)', 34, ARRAY[]::text[]),
    (595, '04', 'EMPTY P NO R', 2908, ARRAY[]::text[]),
    (598, '05', 'LION EMPTY(325ML)', -777, ARRAY[]::text[]),
    (601, '06', 'EMPTY Q', 4858, ARRAY[]::text[]),
    (604, '07', 'EMPTY VA Q', -30552, ARRAY[]::text[]),
    (607, '11', 'DCSL', 0, ARRAY[]::text[]),
    (610, '131', 'DCSL  GRATE SALES', 0, ARRAY[]::text[]),
    (613, '20', 'LION', 0, ARRAY[]::text[]),
    (616, 'BAG', 'BAG', 27936, ARRAY['shoppingbag']::text[]),
    (617, 'G1', 'CRATES', 9, ARRAY[]::text[]),
    (620, 'H30', 'HINGURANA Q RETURN', -21272, ARRAY[]::text[]),
    (621, 'H50', 'HINGURANA Q', -20359, ARRAY[]::text[]),
    (624, 'N15', 'DCSL EMPTY N  RETURN', 1253, ARRAY[]::text[]),
    (627, 'P35', 'DCSL EMPTY P  RETURN', 490, ARRAY[]::text[]),
    (630, 's20', 'brewzer  sake empty', 256, ARRAY[]::text[]),
    (631, 'V30', 'VA EMPTY Q RETURN', 0, ARRAY[]::text[]),
    (632, 'V50', 'VA EMPTY Q', -6403.7, ARRAY[]::text[]),
    (635, 'E100', 'BEER EMPTY', -2691, ARRAY[]::text[]),
    (636, 'E50', 'BEER EMPTY RETRUN', 448, ARRAY[]::text[]),
    (639, 'Q100', 'DCSL EMPTY Q', -273, ARRAY[]::text[]),
    (640, 'Q50', 'DCSL EMPTY Q RETURN', 374, ARRAY[]::text[]),
    (643, 'P70', 'DCSL EMPTY P', -461, ARRAY[]::text[]),
    (646, 'N30', 'DCSL EMPTY N', -1483, ARRAY[]::text[]),
    (651, '012', 'PEPE LOPEZ SILVER 1000ML', -4, ARRAY[]::text[]),
    (656, '013', 'LUCKY FISH TODDY 500ML', 0, ARRAY[]::text[])
  ) AS input(row_number, item_ref, description, raw_quantity, aliases);

  PERFORM pg_advisory_xact_lock(hashtextextended('regal-wine-business-day', 0));
  LOCK TABLE public.products IN SHARE ROW EXCLUSIVE MODE;
  CREATE TEMP TABLE closing_stock_catalog ON COMMIT DROP AS
    SELECT p.id, p.sku, p.name, p.current_stock,
      regexp_replace(lower(p.name), '[^a-z0-9]', '', 'g') AS name_key
    FROM public.products p;
  CREATE TEMP TABLE closing_stock_matches (
    row_number integer PRIMARY KEY, product_id uuid NOT NULL UNIQUE, method integer NOT NULL
  ) ON COMMIT DROP;

  CREATE TEMP TABLE closing_stock_bottle_catalog (
    id uuid PRIMARY KEY, item_ref text, no_bill_ref text, type text, unit text,
    price numeric, display_name text, previous_stock bigint
  ) ON COMMIT DROP;
  CREATE TEMP TABLE closing_stock_bottle_matches (
    row_number integer PRIMARY KEY, price_id uuid NOT NULL
  ) ON COMMIT DROP;
  IF to_regclass('public.bottle_prices') IS NOT NULL AND to_regclass('public.bottles') IS NOT NULL THEN
    LOCK TABLE public.bottle_prices, public.bottles IN SHARE ROW EXCLUSIVE MODE;
    INSERT INTO pg_temp.closing_stock_bottle_catalog
      SELECT b.id, to_jsonb(b)->>'item_ref', to_jsonb(b)->>'no_bill_ref', b.type, b.unit, b.price,
        coalesce(to_jsonb(b)->>'display_name', b.type || ' ' || b.unit), coalesce((
          SELECT sum(CASE WHEN movement.operation_type = 'clear' THEN -abs(movement.quantity) ELSE abs(movement.quantity) END)
          FROM public.bottles movement
          WHERE lower(movement.type) = lower(b.type) AND lower(movement.unit) = lower(b.unit)
        ), 0)
      FROM public.bottle_prices b;
    WITH candidates AS (
      SELECT s.row_number, b.id, count(*) OVER (PARTITION BY s.row_number) AS candidate_count
      FROM pg_temp.closing_stock_source s JOIN pg_temp.closing_stock_bottle_catalog b
        ON upper(s.item_ref) IN (upper(b.item_ref), upper(b.no_bill_ref))
      WHERE s.row_number <> ALL(excluded_rows)
    )
    INSERT INTO pg_temp.closing_stock_bottle_matches
      SELECT c.row_number, c.id FROM candidates c WHERE c.candidate_count = 1;
  END IF;

  -- Resolve reliable names first. Each source row and catalog product can match once.
  FOR stage IN 1..4 LOOP
    WITH candidates AS (
      SELECT s.row_number, c.id,
        count(*) OVER (PARTITION BY s.row_number) AS source_candidates,
        count(*) OVER (PARTITION BY c.id) AS product_candidates
      FROM pg_temp.closing_stock_source s JOIN pg_temp.closing_stock_catalog c ON
        CASE stage
          WHEN 1 THEN lower(btrim(c.sku)) = lower(s.item_ref) AND c.name_key = s.name_key
          WHEN 2 THEN c.name_key = s.name_key
          WHEN 3 THEN c.name_key = ANY(s.aliases)
          WHEN 4 THEN lower(btrim(c.sku)) = lower(s.item_ref)
            AND (SELECT count(*) FROM pg_temp.closing_stock_source same_ref WHERE same_ref.item_ref = s.item_ref) = 1
        END
      WHERE NOT EXISTS (SELECT 1 FROM pg_temp.closing_stock_matches m WHERE m.row_number = s.row_number)
        AND s.row_number <> ALL(excluded_rows)
        AND NOT EXISTS (SELECT 1 FROM pg_temp.closing_stock_matches m WHERE m.product_id = c.id)
        AND NOT EXISTS (SELECT 1 FROM pg_temp.closing_stock_bottle_catalog b
          WHERE upper(s.item_ref) IN (upper(b.item_ref), upper(b.no_bill_ref)))
    )
    INSERT INTO pg_temp.closing_stock_matches
      SELECT c.row_number, c.id, stage FROM candidates c
      WHERE c.source_candidates = 1 AND c.product_candidates = 1;
  END LOOP;

  CREATE TEMP TABLE closing_stock_bottle_totals ON COMMIT DROP AS
    SELECT b.id, b.type, b.unit, b.price, b.previous_stock, sum(s.stock_quantity)::integer AS desired_stock
    FROM pg_temp.closing_stock_bottle_matches m JOIN pg_temp.closing_stock_source s ON s.row_number = m.row_number
    JOIN pg_temp.closing_stock_bottle_catalog b ON b.id = m.price_id
    GROUP BY b.id, b.type, b.unit, b.price, b.previous_stock;

  IF p_apply THEN
    IF to_regnamespace(backup_schema) IS NOT NULL THEN
      RAISE EXCEPTION 'This opening stock import has already been applied. Its backup is in %.', backup_schema;
    END IF;
    SELECT count(*) INTO blocked_count FROM pg_temp.closing_stock_source s
      WHERE s.stock_quantity <> 0 AND s.row_number <> ALL(excluded_rows) AND NOT EXISTS (
        SELECT 1 FROM pg_temp.closing_stock_matches m WHERE m.row_number = s.row_number
      ) AND NOT EXISTS (SELECT 1 FROM pg_temp.closing_stock_bottle_matches m WHERE m.row_number = s.row_number);
    IF blocked_count > 0 THEN
      RAISE EXCEPTION '% non-zero stock rows have no unique catalog match. Run the preview and resolve UNMATCHED rows first.', blocked_count;
    END IF;

    -- Do not overwrite stock after real trading or receiving has started.
    FOR rule IN SELECT * FROM (VALUES
      ('sale_transactions', 'sale_date'), ('purchases', 'purchase_date'),
      ('damages', 'damage_date'), ('returns', 'return_date'),
      ('pos_product_payouts', 'business_date'), ('business_day_closures', 'business_date')
    ) AS dates(table_name, date_column) LOOP
      IF to_regclass('public.' || rule.table_name) IS NULL THEN CONTINUE; END IF;
      EXECUTE format('SELECT count(*) FROM public.%I t WHERE (to_jsonb(t)->>%L)::date > DATE ''2026-12-30''',
        rule.table_name, rule.date_column) INTO later_count;
      IF later_count > 0 THEN RAISE EXCEPTION 'Later activity exists in %. Review before replacing opening stock.', rule.table_name; END IF;
    END LOOP;

    IF EXISTS (SELECT 1 FROM pg_temp.closing_stock_bottle_totals WHERE desired_stock <> previous_stock) THEN
      SELECT p.id INTO import_actor FROM public.profiles p WHERE p.is_active
        ORDER BY CASE p.role::text WHEN 'manager' THEN 0 WHEN 'admin' THEN 1 WHEN 'super_admin' THEN 2 ELSE 3 END, p.id LIMIT 1;
      IF import_actor IS NULL THEN RAISE EXCEPTION 'An active account is required to record bottle opening stock'; END IF;
    END IF;

    EXECUTE format('CREATE SCHEMA %I', backup_schema);
    EXECUTE format('REVOKE ALL ON SCHEMA %I FROM PUBLIC, anon, authenticated', backup_schema);
    EXECUTE format('CREATE TABLE %I.products AS TABLE public.products', backup_schema);
    EXECUTE format('CREATE TABLE %I.source_rows AS TABLE pg_temp.closing_stock_source', backup_schema);
    EXECUTE format('CREATE TABLE %I.excluded_source_rows AS SELECT * FROM pg_temp.closing_stock_source WHERE row_number = ANY($1)',
      backup_schema) USING excluded_rows;
    EXECUTE format('CREATE TABLE %I.matches AS TABLE pg_temp.closing_stock_matches', backup_schema);
    EXECUTE format('CREATE TABLE %I.bottle_matches AS TABLE pg_temp.closing_stock_bottle_matches', backup_schema);
    EXECUTE format('CREATE TABLE %I.bottle_totals AS TABLE pg_temp.closing_stock_bottle_totals', backup_schema);
    IF to_regclass('public.bottles') IS NOT NULL THEN
      EXECUTE format('CREATE TABLE %I.bottles AS TABLE public.bottles', backup_schema);
    END IF;
    IF to_regclass('public.inventory_movements') IS NOT NULL THEN
      EXECUTE format('CREATE TABLE %I.inventory_movements AS TABLE public.inventory_movements', backup_schema);
    END IF;

    PERFORM set_config('app.inventory_reason', 'Opening stock from 30.12.xlsx - end of 2026-12-30', true);
    PERFORM set_config('app.inventory_reference', backup_schema, true);
    UPDATE public.products p SET current_stock = s.stock_quantity, updated_at = now()
      FROM pg_temp.closing_stock_matches m JOIN pg_temp.closing_stock_source s ON s.row_number = m.row_number
      WHERE p.id = m.product_id AND p.current_stock IS DISTINCT FROM s.stock_quantity;
    GET DIAGNOSTICS changed_count = ROW_COUNT;

    IF EXISTS (SELECT 1 FROM pg_temp.closing_stock_bottle_totals WHERE desired_stock <> previous_stock) THEN
      INSERT INTO public.bottles (type, unit, price, quantity, date, user_id, operation_type, created_at)
        SELECT b.type, b.unit, b.price, abs(b.desired_stock - b.previous_stock)::integer,
          DATE '2026-12-30', import_actor, CASE WHEN b.desired_stock > b.previous_stock THEN 'add' ELSE 'clear' END, closing_at
        FROM pg_temp.closing_stock_bottle_totals b WHERE b.desired_stock <> b.previous_stock;
      GET DIAGNOSTICS bottle_entries = ROW_COUNT;
      IF EXISTS (
        SELECT 1 FROM pg_temp.closing_stock_bottle_totals b WHERE b.desired_stock IS DISTINCT FROM coalesce((
          SELECT sum(CASE WHEN movement.operation_type = 'clear' THEN -abs(movement.quantity) ELSE abs(movement.quantity) END)
          FROM public.bottles movement WHERE lower(movement.type) = lower(b.type) AND lower(movement.unit) = lower(b.unit)
        ), 0)
      ) THEN RAISE EXCEPTION 'Bottle opening stock verification failed; the import has been rolled back'; END IF;
    END IF;

    -- The supplied closing stock belongs before the first real trading day.
    IF to_regclass('public.inventory_movements') IS NOT NULL THEN
      UPDATE public.inventory_movements SET occurred_at = closing_at
        WHERE reference = backup_schema AND reason = 'Opening stock from 30.12.xlsx - end of 2026-12-30';
    END IF;
    IF EXISTS (
      SELECT 1 FROM public.products p JOIN pg_temp.closing_stock_matches m ON m.product_id = p.id
      JOIN pg_temp.closing_stock_source s ON s.row_number = m.row_number
      WHERE p.current_stock IS DISTINCT FROM s.stock_quantity
    ) THEN RAISE EXCEPTION 'Stock verification failed; the import has been rolled back'; END IF;
    EXECUTE format('CREATE TABLE %I.import_manifest AS SELECT now() AS imported_at, DATE ''2026-12-30'' AS stock_date, %s AS changed_products, %s AS bottle_opening_entries, %s AS excluded_rows',
      backup_schema, changed_count, bottle_entries, cardinality(excluded_rows));
  END IF;

  RETURN QUERY
    SELECT CASE WHEN p_apply THEN 'APPLIED' ELSE 'PREVIEW ONLY' END,
      s.row_number, s.item_ref, s.description, s.raw_quantity, s.stock_quantity,
      coalesce(c.sku, b.item_ref), coalesce(c.name, b.display_name), coalesce(c.current_stock, b.previous_stock::integer),
      CASE WHEN s.row_number = ANY(excluded_rows) THEN 'EXCLUDED'
        WHEN m.product_id IS NOT NULL THEN 'MATCHED'
        WHEN bm.price_id IS NOT NULL THEN 'MATCHED BOTTLE'
        WHEN s.stock_quantity = 0 THEN 'SKIPPED ZERO' ELSE 'UNMATCHED' END
    FROM pg_temp.closing_stock_source s LEFT JOIN pg_temp.closing_stock_matches m ON m.row_number = s.row_number
    LEFT JOIN pg_temp.closing_stock_catalog c ON c.id = m.product_id
    LEFT JOIN pg_temp.closing_stock_bottle_matches bm ON bm.row_number = s.row_number
    LEFT JOIN pg_temp.closing_stock_bottle_catalog b ON b.id = bm.price_id ORDER BY s.row_number;
END;
$import$;

REVOKE ALL ON FUNCTION private.import_closing_stock_20261230(boolean) FROM PUBLIC, anon, authenticated;

-- Preview only. After resolving UNMATCHED rows, change false to true to apply.
SELECT * FROM private.import_closing_stock_20261230(false);
