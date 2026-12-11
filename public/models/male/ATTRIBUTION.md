# Anatomy data attribution

BodyParts3D, © The Database Center for Life Science, licensed under CC Attribution 4.0 International.

- License: https://dbarchive.biosciencedbc.jp/en/bodyparts3d/lic.html (updated 2025-02-27)
- Dataset: https://dbarchive.biosciencedbc.jp/en/bodyparts3d/download.html
- License terms: https://creativecommons.org/licenses/by/4.0/
- Source geometry: `isa_BP3D_4.0_obj_99.zip`, BodyParts3D 4.0.
- English names and relationships: IS-A and PART-OF concept, element, and inclusion tables from the same archive.
- Publication: Mitsuhashi et al. (2009), BodyParts3D: 3D structure database for anatomical concepts. https://doi.org/10.1093/nar/gkn613

## Adapted files

The `body-*.bin` files in this folder are taken unchanged, and `atlas.json` with one addition (below), from the web-ready copy in Human Atlas by ashemag, https://github.com/ashemag/human-atlas (data CC BY 4.0). That project adapted BodyParts3D: axes and units converted from millimetres/Z-up to metres/Y-up; translated to rest at the stage; geometry simplified using meshoptimizer with a 0.2% relative error limit per structure; normals quantized to signed 16-bit; packed into binary chunks; display system groupings curated. All 2,234 source meshes remain represented. The combined hierarchy contains 3,432 named FMA concepts, which may reference multiple meshes.

## Changed by Synome

In the source data some inner structures cross the skin surface (nasal cartilages, superficial veins and muscles of the legs, the platysma, and others), so they showed through the skin. `tools/male_tuck.py` (run in Blender) moves them under it, in 152 parts: the five nasal cartilages are scaled together to 0.76 about their deep end, and elsewhere the part is pressed in locally, at most 12 mm and mostly a few millimetres. The moved positions are in `body-tucked.bin`; `atlas.json` gains `tucked` (that file) and, per moved part, `tucked` (its offset there). The original positions stay in `body-*.bin`. Skin, hair, eyebrows, lips, the external ear and what shows through the skin's eye openings are not moved.

Source OBJ comments mention an older CC BY-SA 2.1 Japan license. The official current database license linked above supersedes that legacy text and permits redistribution and adaptation under CC BY 4.0.

BodyParts3D represents an adult male reference anatomy based on TARO MRI and anatomical illustration refinements. It is not a complete model of every possible human anatomical structure or variation. Synome is not a clinical tool.

## Underwear

`underwear.bin` is not anatomy: plain briefs shown with the skin, and listed under `underwear` in `atlas.json`.

The briefs are "M_Swimming_trunks_03" by Mindfront (Sweden), a MakeHuman community asset, licensed under CC BY 4.0.

- Source: MakeHuman asset pack "Pants 03", https://static.makehumancommunity.org/assets/assetpacks/pants03.html (`mindfront_male_swimming_trunks_03/m_swimming_trunks_03.obj`)
- License: https://creativecommons.org/licenses/by/4.0/
- Changes (`tools/underwear.py`, run in Blender): only the trunks' geometry is used, without the drawstring, textures or material; it is subdivided, scaled to this body's hips, its front waist raised level with the sides, and pressed onto a smooth membrane over the skin, then given a little thickness. Over the genitals that membrane stands only 0.4 of the way off the body that they would have it, so under the briefs they are pressed in to fit: `atlas.json` lists, under `underwear.pressed`, the points of the skin and of 54 parts inside it that have a second position in `underwear.bin`, which the app uses only while the briefs show. With the briefs off the anatomy is as in the source.
