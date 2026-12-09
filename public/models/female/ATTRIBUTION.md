# Female body attribution

## HuBMAP Human Reference Atlas: united female 3D reference object, v1.10

The female anatomy in this folder (every part in `atlas.json` without `"shared": true`: skin, breasts, subcutaneous fat, brain, eyes, spinal cord, mouth with teeth, gingiva and tongue, laryngeal cartilages, reproductive organs, digestive organs, kidneys and bladder, heart and trunk vessels, lungs and airways, spleen, thymus, a lymph node, sternum, vertebrae and discs, sacrum, coccyx, femur, tibia, fibula, patella, knee ligaments, rectus femoris and the eye muscles) comes from the Human Reference Atlas (HRA) 3D reference organ "united female", version 1.10, made by the HuBMAP consortium. Licensed under CC BY 4.0.

- Source file: `3d-vh-f-united.glb`, https://cdn.humanatlas.io/digital-objects/ref-organ/united-female/v1.10/assets/3d-vh-f-united.glb
- Crosswalk (node names to UBERON/FMA ids): https://raw.githubusercontent.com/hubmapconsortium/hra-kg/main/digital-objects/ref-organ/united-female/v1.10/raw/crosswalk.csv
- Human Reference Atlas: https://humanatlas.io
- License: https://creativecommons.org/licenses/by/4.0/
- Please cite: Börner K, Teichmann SA, Quardokus EM, et al. Anatomical structures, cell types and biomarkers of the Human Reference Atlas. Nature Cell Biology 23, 1117–1128 (2021). https://doi.org/10.1038/s41556-021-00788-6

## MakeHuman: the skin

The skin is not the HRA one (the scan of a 59-year-old donor). It is the MakeHuman base mesh (`hm08`) with MakeHuman's young adult female targets, posed with MakeHuman's own skin weights to stand like the male body (each arm and leg segment turned to the direction of his bones: arms 10.6° from the body, elbows straight, palms forward, feet as his) and subdivided once. MakeHuman's assets (base mesh, targets, skin weights) are released under CC0 1.0 Universal by the MakeHuman team (Data Collection AB, Joel Palmius, Jonas Hauquier).

- Source: https://github.com/makehumancommunity/makehuman (`makehuman/data/3dobjs/base.obj`, `data/targets/macrodetails/…female-young…`, `data/rigs/default_weights.mhw`)
- License: https://github.com/makehumancommunity/makehuman/blob/master/LICENSE.ASSETS.md (CC0 1.0)
- Made by `tools/female_reskin.py` (Blender). She is 1.61 m tall; the HRA body was 1.66 m.

Every part inside was then carried into this body by the same script. Her own parts (the HRA female parts) come from the donor's body shape. The shared BodyParts3D parts come straight from the male body, which she stands like: the placement in the HRA donor body described below is no longer what puts them in her (their `matrix` is kept only as the frame their positions are stored in). For both, each body segment (torso, neck, head, thigh, shank, foot, upper arm, forearm, palm, each finger) keeps a point's place along and around its axis and rescales its distance from the axis so that muscles, bones and organs fill the new skin; around the chest, muscle follows the skin with the bulge of the breasts taken off, so the breast tissue lies over it. Long bones and small bones (141 of them: limb bones, and the bones of the hands and feet) are then put back as rigid wholes, each with its own shape, turned, sized and placed to match where it was carried, and made a little thinner or moved in a few millimetres where it would otherwise show through the skin. The eyeballs are placed in the new eye sockets unchanged in shape. Everything is kept at least 3 mm under the skin. Where her skin is cut differently from the source body's, a part can still run across the open between two places where it is under the skin (what goes from his chest to his arm is under his skin; her armpit is cut higher; the same between the fingers): those triangles, about 5,000 in about 100 parts, are left out, so the part ends at the skin on each side. A shared part with triangles left out has its own triangle list in `body-tucked.bin` (`tuckedIndices`, `tuckedIndexCount`). The shapes and sizes of her organs are therefore approximations fitted to a generic young adult body, not the donor's anatomy as scanned. The shared parts' fitted positions and normals are in `body-tucked.bin`.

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

The limits below describe the fit to the HRA donor body, before the skin was replaced. After `tools/female_reskin.py`:

- with the skin shown, the eyeballs show in the eye openings (as intended), and a few specks of tissue can still be found in the armpits in extreme close-up;
- her hair (a sculpted bob with a side parting and a swept fringe: about ninety wide locks made by `tools/female_hair.py` and fused into one surface in Blender) and her eyebrows (thin raised strips) are part of the Skin mesh, so they hide with the skin; she has no eyelashes;
- with the skin hidden, the muscles that run from the chest and back to the arm end in a ragged edge at the armpit (where their triangles across the open were left out), and so do some small muscles and vessels between the fingers;
- her own parts (from the donor body) and the shared parts (from the male body) are fitted to her skin separately, so where they meet (her spine and his ribs, her thigh bones and his hip bones) they can be a few millimetres apart;
- the teeth, tongue and palate sit in the new skin's mouth hollow but were not shaped to it.

### Fit to the HRA body (before the skin was replaced)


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
