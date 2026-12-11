# Female body attribution

The female body is the male model fitted to a female body: the same parts, with the same ids, names and FMA concepts, in a female skin. Only the sex-specific parts differ. Of the 2,266 parts in `atlas.json`:

- 2,205 are BodyParts3D parts (every part of the male model except the 26 male-only ones), marked `"shared": true`;
- 58 are female-only parts from the HuBMAP Human Reference Atlas;
- 3 are her skin, her hair and her eyebrows (MakeHuman skin; hair and eyebrows made for this project). They carry the ids of the male model's `Skin`, `Hair of head` and `Eyebrow` parts.

## BodyParts3D: the anatomy

BodyParts3D 4.0, © The Database Center for Life Science, CC BY 4.0. See `../male/ATTRIBUTION.md` for the source, licence and citation. The geometry is not copied: each shared part points at the male chunk files (`../male/body-N.bin`) for its triangles, and its positions and normals in her body are in `body-tucked.bin` (at the part's `tucked` offset; a part with triangles left out also has its own triangle list there, `tuckedIndices` and `tuckedIndexCount`).

Left out, as male-only: penis (corpus cavernosum, corpus spongiosum, glans), testes, epididymides, deferent ducts, seminal vesicles, prostate, the male urethra, pubic hair, and the testicular and penile vessels.

## HuBMAP Human Reference Atlas: the female-only parts

The uterus (its walls, body, fundus, cornua, lower segment, cervix and its openings), ovaries, uterine tubes, vagina, their ligaments (broad, round, cardinal, uterosacral, ovarian and suspensory ligaments, mesosalpinx, mesovarium), the uterovesical pouch, the uterine arteries and veins, and the breast parts (mammary lobes, lactiferous ducts and sinuses, areolae, areolar tubercles, nipples, fat and suspensory ligaments) come from the Human Reference Atlas (HRA) 3D reference organ "united female", version 1.10, made by the HuBMAP consortium. Licensed under CC BY 4.0.

- Source file: `3d-vh-f-united.glb`, https://cdn.humanatlas.io/digital-objects/ref-organ/united-female/v1.10/assets/3d-vh-f-united.glb
- Crosswalk (node names to UBERON/FMA ids): https://raw.githubusercontent.com/hubmapconsortium/hra-kg/main/digital-objects/ref-organ/united-female/v1.10/raw/crosswalk.csv
- Human Reference Atlas: https://humanatlas.io
- License: https://creativecommons.org/licenses/by/4.0/
- Please cite: Börner K, Teichmann SA, Quardokus EM, et al. Anatomical structures, cell types and biomarkers of the Human Reference Atlas. Nature Cell Biology 23, 1117–1128 (2021). https://doi.org/10.1038/s41556-021-00788-6

Changes made: converted with `tools/female_glb_export.py` (Blender) and `tools/build-female.mjs` (coincident vertices welded, meshes decimated, node transforms applied, normals quantized to 16 bits), part names made readable from the node names, each part linked to its crosswalk ontology id, then moved and reshaped into her body as described below. Every other part of the HRA model (its skin, brain, organs, vessels, spine and leg bones) is no longer used: the BodyParts3D parts take their place, so both bodies have the same structures.

## MakeHuman: the skin

Her skin is the MakeHuman base mesh (`hm08`) with MakeHuman's young adult female targets, posed with MakeHuman's own skin weights to stand like the male body (each arm and leg segment turned to the direction of his bones) and subdivided once. MakeHuman's assets (base mesh, targets, skin weights) are released under CC0 1.0 Universal by the MakeHuman team (Data Collection AB, Joel Palmius, Jonas Hauquier).

- Source: https://github.com/makehumancommunity/makehuman (`makehuman/data/3dobjs/base.obj`, `data/targets/macrodetails/…female-young…`, `data/rigs/default_weights.mhw`)
- License: https://github.com/makehumancommunity/makehuman/blob/master/LICENSE.ASSETS.md (CC0 1.0)

Her hair (a sculpted bob, `tools/female_hair.py`) and her eyebrows are made by this project's scripts. She is 1.61 m tall.

## Underwear

`underwear.bin` is not anatomy: plain briefs and a bra shown with the skin, and listed under `underwear` in `atlas.json`. Both are made by `tools/underwear.py` (run in Blender) on a smooth membrane over the skin.

- The briefs are "M_Swimming_trunks_03" by Mindfront (Sweden), a MakeHuman community asset, licensed under CC BY 4.0 (https://creativecommons.org/licenses/by/4.0/). Source: MakeHuman asset pack "Pants 03", https://static.makehumancommunity.org/assets/assetpacks/pants03.html (`mindfront_male_swimming_trunks_03/m_swimming_trunks_03.obj`). Changes: only the trunks' geometry is used, without the drawstring, textures or material; it is subdivided, scaled to her hips, its front waist raised level with the sides, pressed onto the membrane and given a little thickness.
- The bra was made for this project: the membrane itself, cut to shape.

## How the parts are fitted (`tools/female_reskin.py`, Blender)

- Every male part is carried from the male body into her skin by a warp built like a rig. Each body segment (torso, neck, head, thigh, shank, foot, upper arm, forearm, palm, each finger) has an axis between two joints in both bodies; a point keeps its place along and around the axis, and its distance from the axis is rescaled so that muscles, bones and organs fill her skin. The joints of her skin are placed where the ends of the bones belong (the top of the humerus, the femoral head, the gap of the knee), and the head's axis is turned by the angle between the two faces, so his eye sockets and mouth land on hers. What lies within the ribcage belongs to the torso, not to the arm that hangs against it.
- Around the chest, muscle and bone follow her skin with the bulge of the breasts taken off; the HRA breast parts lie between that chest wall and her skin, aligned on the nipples.
- Long bones, small bones, the clavicles, the shoulder blades, the heel bones, the vertebrae and the teeth (198 parts) are put back as rigid wholes, each with its own shape, turned, sized and placed to match where it was carried, and made a little thinner or moved in a few millimetres where it would otherwise show.
- The eyeballs are the male ones, placed unchanged in shape in her eye sockets (15 mm radius); the soft parts of the orbit follow them.
- Everything is kept at least 3 mm under the skin (40,739 vertices of 382 parts were moved under it). The brain, its coverings and vessels are kept inside the skull the same way. The male `Lip` part is a flat band 1.5 mm behind the slit between her lips.
- Where her skin is cut differently from his, a part can run across the open between two places where it is under the skin (from the chest to the arm at the armpit, between the fingers). Those triangles, 1,467 in 54 parts, are left out, so the part ends at the skin on each side.
- The HRA female-only parts are carried from the HRA donor's body shape by the same kind of rig, then the pelvic ones are moved by the difference between where the two rigs put the hip bones (21.5 mm up, 3.3 mm forward) and the ovaries and tube ends are drawn in toward the uterus. The HRA model has its two round ligaments of the uterus under each other's names; their geometry is swapped back. The breast fat is kept within her breasts.
- The male bladder, drawn full, reaches back to the rectum and leaves no room for the vagina and cervix. In her body it is shortened front to back to 58% (its front wall stays behind the pubis), and the ends of the ureters follow. The male sigmoid colon, which fills the space above the bladder, is moved up and to her left by up to 45 mm near the uterus, with its artery and vein, and not at all where it joins the rectum; the left ovary, with its tube end and ligaments, is moved clear of what stays.

## Known limits

The shapes and sizes of her organs are approximations: male anatomy rescaled to a generic young adult female body, not a woman's anatomy as scanned.

- Whatever the male model lacks, she lacks too: it has no solid lungs (only the airways and vessels in them) and only the caudate lobe of the liver, and no thyroid, parathyroid or bone marrow.
- She has no urethra (the male one runs through the penis and is left out; the HRA model has none).
- The female pelvic organs are fitted among male ones and still overlap them in places: a few percent of the uterus lies inside the bladder, about a tenth of the cervix inside the colon, the uterosacral ligaments run partly through the rectum, and the ends of the uterine tubes and the suspensory ligament of the left ovary partly through the colon and its mesentery. The lower end of the vagina stops about 35 mm above the skin.
- Her pelvis is the male pelvis rescaled to her hips, not a female-shaped pelvis; the same holds for the rest of the skeleton.
- Her skin has long shanks for her height, so her tibia is nearly as long as the male one while her femur and humerus are 6% shorter, and the knee joint is a few millimetres open.
- With the skin hidden: the index fingers are slightly kinked at the middle joint, some small muscles and vessels of the hand are ragged between the fingers, and a few specks of bone show under the chin.
- The eyeballs (30 mm across, sized to her eyelids) are large for the skull's eye sockets.
- The eye sockets of the skull sit about 5 mm nearer the midline than her eyes on each side.
- Her hair and eyebrows hide with the skin layer; she has no eyelashes.

Synome is not a clinical tool.
