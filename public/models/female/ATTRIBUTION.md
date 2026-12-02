# Female body attribution

## HuBMAP Human Reference Atlas: united female 3D reference object, v1.10

The female anatomy in this folder (every part in `atlas.json` without `"shared": true`: skin, breasts, subcutaneous fat, brain, eyes, spinal cord, mouth with teeth, gingiva and tongue, laryngeal cartilages, reproductive organs, digestive organs, kidneys and bladder, heart and trunk vessels, lungs and airways, spleen, thymus, a lymph node, sternum, vertebrae and discs, sacrum, coccyx, femur, tibia, fibula, patella, knee ligaments, rectus femoris and the eye muscles) comes from the Human Reference Atlas (HRA) 3D reference organ "united female", version 1.10, made by the HuBMAP consortium. Licensed under CC BY 4.0.

- Source file: `3d-vh-f-united.glb`, https://cdn.humanatlas.io/digital-objects/ref-organ/united-female/v1.10/assets/3d-vh-f-united.glb
- Crosswalk (node names to UBERON/FMA ids): https://raw.githubusercontent.com/hubmapconsortium/hra-kg/main/digital-objects/ref-organ/united-female/v1.10/raw/crosswalk.csv
- Human Reference Atlas: https://humanatlas.io
- License: https://creativecommons.org/licenses/by/4.0/
- Please cite: Börner K, Teichmann SA, Quardokus EM, et al. Anatomical structures, cell types and biomarkers of the Human Reference Atlas. Nature Cell Biology 23, 1117–1128 (2021). https://doi.org/10.1038/s41556-021-00788-6

## Changes made

- Converted with `tools/female_glb_export.py` (Blender) and `tools/build-female.mjs`: coincident vertices welded, meshes decimated (about 7.8 million to 1.0 million triangles), node transforms applied, normals quantized to 16 bits, packed into the binary chunks `body-*.bin`.
- Left out: the placenta and umbilical structures (pregnancy anatomy) and the four ilium meshes (`VH_F_ilium_*`), which are replaced by complete shared hip bones (see below).
- The whole model was moved up by 0.793 m so the feet rest at y = 0; units (metres) and axes (Y up, +Z front) are unchanged.
- Part names were made readable from the node names; each part is linked to its crosswalk ontology id.

## Combination with BodyParts3D

The HRA female model has no complete skeleton (no skull, ribs, clavicles, scapulae, arms, hands, feet, or pubis and ischium), almost no muscles, few limb, neck and head vessels, and no stomach, oesophagus, adrenal glands or pituitary. These come from BodyParts3D 4.0 (© The Database Center for Life Science, CC BY 4.0, see `../male/ATTRIBUTION.md`). They are marked `"shared": true` in `atlas.json` and shown in the app as "shared model". Their geometry is not copied: each shared part points at the male chunk files and carries a 4×4 matrix fitted by `tools/build-female.mjs`:

- heights from bones present in both models (ankle, knee, hip, T12, T1, C1);
- widths and depths from cross-sections of the two skins (torso, each leg), with a margin for her thicker fat layer;
- the face from the eyes, teeth and head skin; the cranial vault (frontal, parietal, occipital and temporal bones) separately, turned 7° (half of the difference in brain pitch) and scaled so its outer surface lies 30% of the way from her brain to her scalp;
- each arm as three segments (upper arm, forearm, hand) rotated onto her arm pose, the hand turned and centred onto hers;
- the hip bones from her femoral heads, her ilium extent and her midline.

Male-only parts (penis, testes, epididymides, deferent ducts, seminal vesicles, prostate, male urethra, pubic hair and their vessels) are not included. A male part is also left out whenever the HRA model depicts the same structure (its FMA concept already holds a female part), so no structure is shown twice; and the male vessels and mesenteries of organs the HRA model provides itself (its liver, intestines, pancreas, spleen, kidneys, heart; listed in `tools/build-female.mjs`) are left out because they follow the male organs' layout and would not line up with hers.

## Known fit limits

The fit is approximate. With the skin shown, a few shared parts still show through it:

- the finger tips (her fingers are spread and curled, the male ones straight);
- strips of forearm muscle on the back of the upper forearm, near the elbow, and some small muscles of the hand;
- small muscle patches at the sides of the chest beside the breasts;
- superficial veins and a strip of shin muscle at the front of the lower legs, the iliotibial tract on the outer thighs, the toe tips;
- a small sliver of the iliac crest at the waist.

Inside the body:

- her brain (HRA) comes within 4 mm of her scalp at the back and 8 mm at the top, leaving no room for bone. The shared vault is kept under her scalp and covers most of her brain, but with the skin hidden the lowest parts of her occipital lobes and her cerebellum show below the occipital bone from behind, the lower temporal lobes show below the temporal bones from the side, a little of the frontal lobes shows above the orbits, and two small patches of parietal lobe show at the top of the back of the skull. Where the vault does cover the brain, the bone's inner part overlaps the outer brain surface;
- the two shared hip bones leave a gap of a few millimetres at the pubic symphysis;
- the female body has no urethra (the HRA model has none and the male one cannot be used);
- vessels the HRA model lacks around its own organs (for example the pancreatic arteries) are therefore missing.

Synome is not a clinical tool.
