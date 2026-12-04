// The two synthetic demo patients (DESIGN section 9). Invented people, invented values, documents generated from this
// file (tools/make-demo-docs.mjs) and stores built from it (tools/build-demo.mjs): one source, so the documents and the
// records can never disagree. Nothing here is a real person or a real patient record.
import { createHash } from 'node:crypto';

export const NOTICE = 'Synthetic demo document – not a real patient';
// The same notice in the document's own language, printed under the English one.
export const NOTICE_IN = { ca: 'Document de demostració sintètic – no és un pacient real', es: 'Documento de demostración sintético – no es un paciente real' };
export const IMAGE_LABEL = 'SYNTHETIC IMAGE – not a real radiograph';

// Stable ids for the demo build (same shape as the app's own random ids, so every id check still applies).
export function demoId(prefix, patient, key) {
  const h = createHash('sha256').update(`synome-demo|${patient}|${key}`).digest('hex');
  return `${prefix}:${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

// A lab report: lines [marker id, printed name, value, unit, printed low, printed high]. A null range is not printed on
// the report (the graph's range applies). Every line becomes one result record with the same value, unit and range.
const lab = (key, date, lang, file, labName, lines) => ({ key, kind: 'lab-report', date, lang, file, labName, lines });
const doc = (key, kind, date, lang, file, title, body, more = {}) => ({ key, kind, date, lang, file, title, body, ...more });

export const PATIENTS = {
  male: {
    id: 'male', name: 'Pau Serra', label: 'digestive case', sex: 'male', birthDate: '1986-03-14',
    blurb: 'Reflux treated with omeprazole since 2023, then three years of slowly falling iron, B12 and vitamin D, anaemia and tiredness, a positive coeliac antibody test and a biopsy in 2026, and the first improvement on supplements and a gluten-free diet.',
    start: 'symptom:fatigue',
    documents: [
      doc('m01', 'note', '2023-02-06', 'en', 'm01-gp-note-2023-02-06-en.pdf', 'Primary care visit note', [
        'Reason for visit: burning behind the breastbone after meals and at night for about three months (since November 2022).',
        'No weight loss, no difficulty swallowing, no vomiting, no black stools.',
        'Assessment: symptoms typical of acid reflux.',
        'Plan: omeprazole 20 mg once daily before breakfast. Lifestyle advice (smaller evening meals, raise the head of the bed). Review in 8 weeks; routine blood tests in March.',
      ]),
      lab('m02', '2023-03-13', 'ca', 'm02-laboratori-2023-03-13-ca.pdf', 'Laboratori Clínic Sant Martí (fictici)', [
        ['marker:haemoglobin', 'Hemoglobina', 148, 'g/L', 130, 170],
        ['marker:mcv', 'Volum corpuscular mitjà (VCM)', 89, 'fL', 80, 100],
        ['marker:ferritin', 'Ferritina', 96, 'µg/L', 30, 300],
        ['marker:serum-iron', 'Ferro sèric', 19, 'µmol/L', 10, 30],
        ['marker:transferrin-saturation', 'Saturació de transferrina', 31, '%', 20, 50],
        ['marker:vitamin-b12', 'Vitamina B12', 412, 'pmol/L', 145, 569],
        ['marker:vitamin-d', 'Vitamina D (25-OH)', 58, 'nmol/L', null, null],
        ['marker:tsh', 'TSH', 1.9, 'mU/L', 0.35, 4.94],
        ['marker:creatinine', 'Creatinina', 84, 'µmol/L', 59, 104],
        ['marker:fasting-glucose', 'Glucosa (dejú)', 4.9, 'mmol/L', 3.9, 5.5],
      ]),
      lab('m03', '2024-04-22', 'es', 'm03-analitica-2024-04-22-es.pdf', 'Laboratorio de Análisis Clínicos Delta (ficticio)', [
        ['marker:haemoglobin', 'Hemoglobina', 141, 'g/L', 130, 175],
        ['marker:mcv', 'VCM', 87, 'fL', 80, 98],
        ['marker:ferritin', 'Ferritina', 44, 'ng/mL', 30, 400],
        ['marker:serum-iron', 'Hierro', 73, 'µg/dL', 65, 175],
        ['marker:transferrin-saturation', 'Índice de saturación de transferrina', 22, '%', 20, 50],
        ['marker:vitamin-b12', 'Vitamina B12', 363, 'pg/mL', 197, 771],
        ['marker:vitamin-d', '25-hidroxivitamina D', 17.2, 'ng/mL', 30, 100],
        ['marker:tsh', 'TSH', 2.2, 'mU/L', 0.4, 4.0],
        ['marker:creatinine', 'Creatinina', 86, 'µmol/L', 62, 106],
        ['marker:fasting-glucose', 'Glucosa', 5.1, 'mmol/L', 3.9, 6.1],
      ]),
      lab('m04', '2025-05-19', 'en', 'm04-lab-2025-05-19-en.png', 'Riverside Health Laboratory (fictitious)', [
        ['marker:haemoglobin', 'Haemoglobin', 129, 'g/L', 130, 170],
        ['marker:mcv', 'MCV', 82, 'fL', 80, 100],
        ['marker:rdw', 'RDW', 15.4, '%', 11.5, 14.5],
        ['marker:ferritin', 'Ferritin', 17, 'µg/L', 30, 400],
        ['marker:serum-iron', 'Serum iron', 8, 'µmol/L', 10, 30],
        ['marker:transferrin-saturation', 'Transferrin saturation', 12, '%', 20, 50],
        ['marker:vitamin-b12', 'Vitamin B12', 171, 'pmol/L', null, null],
        ['marker:vitamin-d', 'Vitamin D (25-OH)', 13.2, 'ng/mL', null, null],
        ['marker:creatinine', 'Creatinine', 82, 'µmol/L', null, null],
        ['marker:fasting-glucose', 'Glucose (fasting)', 4.8, 'mmol/L', null, null],
      ]),
      lab('m05', '2026-02-23', 'ca', 'm05-laboratori-2026-02-23-ca.pdf', 'Laboratori Clínic Sant Martí (fictici)', [
        ['marker:haemoglobin', 'Hemoglobina', 119, 'g/L', 130, 170],
        ['marker:mcv', 'Volum corpuscular mitjà (VCM)', 84, 'fL', 80, 100],
        ['marker:mch', 'Hemoglobina corpuscular mitjana (HCM)', 27.6, 'pg', 27, 32],
        ['marker:rdw', 'Amplitud de distribució eritrocitària (ADE)', 17.2, '%', 11.5, 14.5],
        ['marker:ferritin', 'Ferritina', 9, 'µg/L', 30, 300],
        ['marker:serum-iron', 'Ferro sèric', 6, 'µmol/L', 10, 30],
        ['marker:transferrin-saturation', 'Saturació de transferrina', 8, '%', 20, 50],
        ['marker:vitamin-b12', 'Vitamina B12', 124, 'pmol/L', 145, 569],
        ['marker:folate', 'Folat sèric', 4.1, 'µg/L', 3.0, 20.0],
        ['marker:vitamin-d', 'Vitamina D (25-OH)', 27, 'nmol/L', 50, 125],
        ['marker:ttg-iga', 'Anticossos antitransglutaminasa IgA', 94, 'U/mL', null, 7],
        ['marker:iga', 'Immunoglobulina A total', 2.3, 'g/L', 0.7, 4.0],
        ['marker:tsh', 'TSH', 2.0, 'mU/L', 0.35, 4.94],
        ['marker:creatinine', 'Creatinina', 80, 'µmol/L', 59, 104],
        ['marker:fasting-glucose', 'Glucosa (dejú)', 4.7, 'mmol/L', 3.9, 5.5],
      ]),
      doc('m06', 'note', '2026-04-20', 'es', 'm06-informe-digestivo-2026-04-20-es.pdf', 'Servicio de Aparato Digestivo – informe de consulta', [
        'Motivo: anemia ferropénica, déficit de vitamina B12 y de vitamina D, cansancio desde 2024, hinchazón abdominal y diarrea desde 2025. Toma omeprazol 20 mg/día desde febrero de 2023.',
        'Analítica del 23/02/2026: anticuerpos antitransglutaminasa IgA 94 U/mL (normal < 7), IgA total normal.',
        'Gastroscopia con biopsias duodenales el 14/04/2026: atrofia vellositaria parcial con linfocitosis intraepitelial (Marsh 3a).',
        'Diagnóstico: enfermedad celíaca.',
        'Plan: dieta sin gluten estricta; suplementos de hierro, vitamina B12 y vitamina D (ver lista de medicación); revisar la necesidad de omeprazol en atención primaria. Control analítico en 3 meses.',
      ]),
      doc('m07', 'medication-list', '2026-05-04', 'en', 'm07-medication-list-2026-05-04-en.pdf', 'Current medication list', [
        '• Omeprazole 20 mg once daily before breakfast (since 06/02/2023)',
        '• Ferrous sulfate 200 mg once daily (since 20/04/2026)',
        '• Hydroxocobalamin 1 mg intramuscular injection on alternate days until the tingling improves, then every 2 months (since 20/04/2026)',
        '• Colecalciferol (vitamin D3) 25,000 IU every 2 weeks (since 20/04/2026)',
        'Allergies: none known.',
      ]),
      lab('m08', '2026-07-13', 'en', 'm08-lab-2026-07-13-en.pdf', 'Hospital General Laboratory (fictitious)', [
        ['marker:haemoglobin', 'Haemoglobin', 128, 'g/L', 130, 170],
        ['marker:mcv', 'MCV', 83, 'fL', 80, 100],
        ['marker:rdw', 'RDW', 16.0, '%', 11.5, 14.5],
        ['marker:ferritin', 'Ferritin', 21, 'µg/L', 30, 400],
        ['marker:serum-iron', 'Serum iron', 10, 'µmol/L', 10, 30],
        ['marker:transferrin-saturation', 'Transferrin saturation', 15, '%', 20, 50],
        ['marker:vitamin-b12', 'Vitamin B12', 486, 'pmol/L', 150, 650],
        ['marker:vitamin-d', 'Vitamin D (25-OH)', 48, 'nmol/L', 50, 125],
        ['marker:ttg-iga', 'Tissue transglutaminase IgA', 36, 'U/mL', null, 7],
      ]),
      lab('m09', '2026-11-16', 'es', 'm09-analitica-2026-11-16-es.pdf', 'Laboratorio de Análisis Clínicos Delta (ficticio)', [
        ['marker:haemoglobin', 'Hemoglobina', 137, 'g/L', 130, 175],
        ['marker:mcv', 'VCM', 86, 'fL', 80, 98],
        ['marker:ferritin', 'Ferritina', 34, 'ng/mL', 30, 400],
        ['marker:serum-iron', 'Hierro', 79, 'µg/dL', 65, 175],
        ['marker:transferrin-saturation', 'Índice de saturación de transferrina', 22, '%', 20, 50],
        ['marker:vitamin-b12', 'Vitamina B12', 584, 'pg/mL', 197, 771],
        ['marker:vitamin-d', '25-hidroxivitamina D', 25, 'ng/mL', 30, 100],
        ['marker:ttg-iga', 'Anticuerpos antitransglutaminasa IgA', 12, 'U/mL', null, 10],
        ['marker:tsh', 'TSH', 1.8, 'mU/L', null, null],
        ['marker:creatinine', 'Creatinina', 81, 'µmol/L', null, null],
        ['marker:fasting-glucose', 'Glucosa', 4.9, 'mmol/L', null, null],
      ]),
    ],
    // Records that are not lab lines: from a document (doc) or typed by the person (no doc). originalText: the
    // document's own words.
    records: [
      { kind: 'taking', target: 'medication:omeprazole', start: '2023-02-06', dose: '20 mg once daily', doc: 'm01', originalText: 'omeprazole 20 mg once daily before breakfast' },
      { kind: 'episode', target: 'symptom:heartburn', start: '2022-11-01', end: '2023-04-15', severity: 'moderate', doc: 'm01', originalText: 'burning behind the breastbone after meals and at night for about three months (since November 2022)' },
      { kind: 'episode', target: 'symptom:fatigue', start: '2024-06-10', severity: 'moderate', note: 'Tired most afternoons; stopped running.' },
      { kind: 'episode', target: 'symptom:bloating', start: '2024-11-01', severity: 'mild' },
      { kind: 'episode', target: 'symptom:diarrhoea', start: '2025-01-15', end: '2026-06-30', severity: 'mild', note: 'Loose stools most days; settled on the gluten-free diet.' },
      { kind: 'episode', target: 'symptom:pins-and-needles', start: '2026-01-10', end: '2026-08-31', severity: 'mild', note: 'Tingling in both feet.' },
      { kind: 'finding', target: 'FMA7206', date: '2026-04-14', doc: 'm06', text: 'Duodenal biopsies: partial villous atrophy with intraepithelial lymphocytosis (Marsh 3a).', originalText: 'atrofia vellositaria parcial con linfocitosis intraepitelial (Marsh 3a)' },
      { kind: 'episode', target: 'condition:coeliac-disease', start: '2026-04-20', doc: 'm06', originalText: 'Diagnóstico: enfermedad celíaca.' },
      { kind: 'taking', target: 'medication:ferrous-sulfate', start: '2026-04-20', dose: '200 mg once daily', doc: 'm07', originalText: 'Ferrous sulfate 200 mg once daily (since 20/04/2026)' },
      { kind: 'taking', target: 'medication:hydroxocobalamin', start: '2026-04-20', dose: '1 mg injection on alternate days, then every 2 months', doc: 'm07', originalText: 'Hydroxocobalamin 1 mg intramuscular injection on alternate days until the tingling improves, then every 2 months (since 20/04/2026)' },
      { kind: 'taking', target: 'medication:colecalciferol', start: '2026-04-20', dose: '25,000 IU every 2 weeks', doc: 'm07', originalText: 'Colecalciferol (vitamin D3) 25,000 IU every 2 weeks (since 20/04/2026)' },
    ],
    charts: [
      { title: 'Iron stores and haemoglobin', markers: ['marker:ferritin', 'marker:haemoglobin'], overlays: ['medication:omeprazole', 'medication:ferrous-sulfate', 'condition:coeliac-disease'] },
      { title: 'Vitamin B12 on omeprazole', markers: ['marker:vitamin-b12', 'marker:mcv'], overlays: ['medication:omeprazole', 'medication:hydroxocobalamin', 'symptom:pins-and-needles'] },
      { title: 'Coeliac antibody and vitamin D', markers: ['marker:ttg-iga', 'marker:vitamin-d'], overlays: ['condition:coeliac-disease', 'medication:colecalciferol'] },
    ],
    intro: [
      // Each step sets everything it needs (as-of date, hidden body systems, selection), so they work in any order.
      { text: 'Trace back his fatigue as of 1 March 2026, before treatment, up to 5 steps: each possible explanation lists his own results on its path, and his coeliac antibody test (tTG-IgA 94 U/mL) shows beside coeliac disease as "also fits".',
        action: { type: 'traceback', id: 'symptom:fatigue', dir: 'high', hops: 5, asOf: '2026-03-01' } },
      { text: 'What if omeprazole is taken? Less stomach acid, so less B12 and iron absorbed: each expected change is checked against his results of February 2026.',
        action: { type: 'whatif', id: 'medication:omeprazole', dir: 'high', hops: 4, asOf: '2026-03-01' } },
      { text: 'Open Dashboards: ferritin, B12 and vitamin D fall for three years, then recover after April 2026. Three charts are pinned.',
        action: { type: 'dashboards', asOf: '2026-11-30' } },
      { text: 'Open the query console with a prepared query: every low result taken while on a medicine whose signed path lowers it.',
        action: { type: 'console', example: 'Low results while on a medicine', asOf: '2026-11-30' } },
      { text: 'Select the biopsy finding read from the gastroenterology note (a Spanish PDF), as of May 2026 with skin, muscles and bones hidden: the duodenum lights up, and the graph shows the note it came from.',
        action: { type: 'select', record: 'finding:FMA7206@2026-04-14', open: 'm06', asOf: '2026-05-01', hide: ['integumentary', 'muscular', 'skeletal'] } },
      { text: 'Ask the chat (needs an API key): "What could explain my fatigue in early 2026?"',
        action: { type: 'chat', text: 'What could explain my fatigue in early 2026?', asOf: '2026-11-30' } },
    ],
  },

  female: {
    id: 'female', name: 'Nora Castell', label: 'injury case', sex: 'female', birthDate: '1993-07-22',
    blurb: 'A trail runner with low iron from heavy periods who falls on 12 September 2026: a broken right wrist (distal radius) and a bruised, bleeding left thigh muscle. X-rays with reports at the injury and six weeks later, muscle markers rising and settling, a bone-formation marker (P1NP) rising while the bone heals, painkiller courses.',
    start: 'symptom:bone-pain',
    documents: [
      lab('f01', '2026-06-08', 'ca', 'f01-laboratori-2026-06-08-ca.pdf', 'Laboratori Clínic Sant Martí (fictici)', [
        ['marker:haemoglobin', 'Hemoglobina', 121, 'g/L', 120, 155],
        ['marker:mcv', 'Volum corpuscular mitjà (VCM)', 81, 'fL', 80, 100],
        ['marker:ferritin', 'Ferritina', 11, 'µg/L', 15, 150],
        ['marker:serum-iron', 'Ferro sèric', 8, 'µmol/L', 9, 30],
        ['marker:transferrin-saturation', 'Saturació de transferrina', 12, '%', 15, 50],
        ['marker:vitamin-d', 'Vitamina D (25-OH)', 46, 'nmol/L', null, null],
        ['marker:tsh', 'TSH', 1.6, 'mU/L', 0.35, 4.94],
        ['marker:creatinine', 'Creatinina', 66, 'µmol/L', 45, 84],
      ]),
      doc('f02', 'note', '2026-06-15', 'ca', 'f02-nota-metgessa-2026-06-15-ca.pdf', 'Atenció primària – nota de visita', [
        'Motiu: revisió de l\'analítica del 08/06/2026. Menstruacions abundants des de juny de 2025 (canvia de compresa cada 2 hores els dos primers dies). Corredora de muntanya.',
        'Ferritina 11 µg/L i saturació de transferrina 12 %: dèficit de ferro sense anèmia (hemoglobina 121 g/L).',
        'Pla: sulfat ferrós 200 mg en dies alterns durant 4 mesos. Derivació a ginecologia per les menstruacions abundants. Control en 4 mesos.',
      ]),
      doc('f03', 'note', '2026-09-12', 'en', 'f03-emergency-report-2026-09-12-en.pdf', 'Emergency department – discharge report', [
        'Mechanism: fall while trail running downhill. Landed on the outstretched right hand; the front of the left thigh struck a rock.',
        'Examination: right wrist swollen and tender over the distal radius, no wound, hand nerves and circulation normal. Left anterior thigh swollen and bruised, painful knee bending, able to bear weight.',
        'Before imaging: urine pregnancy test negative.',
        'Bloods: see results table below.',
        'Imaging: X-ray of the right wrist (see radiology report). Point-of-care ultrasound of the left thigh: intramuscular haematoma of about 4 cm in the rectus femoris, no tendon rupture.',
        'Diagnosis: closed extra-articular fracture of the right distal radius; contusion of the left rectus femoris with haematoma.',
        'Treatment: below-elbow cast. Ibuprofen 400 mg up to three times a day with food for 7 days; paracetamol 1 g up to four times a day as needed. Rest, ice and compression for the thigh. Fracture clinic in 2 days.',
      ], { lines: [
        ['marker:ck', 'Creatine kinase (CK)', 1840, 'U/L', 26, 192],
        ['marker:crp', 'C-reactive protein (CRP)', 18, 'mg/L', null, 5],
        ['marker:haemoglobin', 'Haemoglobin', 118, 'g/L', 120, 150],
        ['marker:white-cell-count', 'White cell count', 11.8, '×10^9/L', 4.0, 11.0],
        ['marker:creatinine', 'Creatinine', 70, 'µmol/L', 45, 84],
        ['marker:urine-hcg', 'Urine pregnancy test', 'negative', null, null, null],
      ] }),
      doc('f04', 'xray-image', '2026-09-12', 'en', 'f04-xray-right-wrist-2026-09-12.jpg', 'X-ray right wrist', null, {
        structure: 'FMA23464', drawing: 'fracture', report: 'f04-xray-report-2026-09-12-en.txt', reportText: [
          'RADIOLOGY REPORT – X-ray of the right wrist, 2 views (PA and lateral). 12/09/2026.',
          'Clinical information: fall on the outstretched hand.',
          'Findings: transverse fracture of the distal radial metaphysis, about 2 cm proximal to the radiocarpal joint, with mild dorsal angulation (about 10 degrees) and no intra-articular extension. Ulnar styloid intact. Carpal alignment preserved. Soft-tissue swelling over the dorsum of the wrist.',
          'Conclusion: extra-articular distal radius fracture, minimally displaced.',
        ] }),
      lab('f05', '2026-09-14', 'es', 'f05-analitica-2026-09-14-es.pdf', 'Laboratorio de Análisis Clínicos Delta (ficticio)', [
        ['marker:ck', 'Creatina quinasa (CK)', 2650, 'U/L', 26, 192],
        ['marker:crp', 'Proteína C reactiva (PCR)', 26, 'mg/L', null, 5],
        ['marker:alp', 'Fosfatasa alcalina', 82, 'U/L', null, null],
        ['marker:calcium', 'Calcio', 9.4, 'mg/dL', 8.6, 10.2],
        ['marker:vitamin-d', '25-hidroxivitamina D', 16.4, 'ng/mL', 30, 100],
        ['marker:p1np', 'P1NP (propéptido N-terminal del procolágeno tipo 1)', 58, 'ng/mL', 15, 59],
      ]),
      lab('f06', '2026-09-28', 'en', 'f06-lab-2026-09-28-en.pdf', 'Hospital General Laboratory (fictitious)', [
        ['marker:ck', 'Creatine kinase (CK)', 210, 'U/L', 26, 192],
        ['marker:crp', 'C-reactive protein (CRP)', 6, 'mg/L', null, 5],
        ['marker:alp', 'Alkaline phosphatase (ALP)', 98, 'U/L', null, null],
        ['marker:p1np', 'P1NP', 96, 'µg/L', 15, 59],
        ['marker:haemoglobin', 'Haemoglobin', 123, 'g/L', 120, 150],
      ]),
      doc('f07', 'xray-image', '2026-10-26', 'en', 'f07-xray-right-wrist-2026-10-26.jpg', 'X-ray right wrist (follow-up)', null, {
        structure: 'FMA23464', drawing: 'healing', report: 'f07-xray-report-2026-10-26-en.txt', reportText: [
          'RADIOLOGY REPORT – X-ray of the right wrist, follow-up at 6 weeks, out of cast. 26/10/2026.',
          'Comparison: 12/09/2026.',
          'Findings: healing distal radius fracture with bridging callus on the dorsal and volar sides; the fracture line is less distinct. Alignment unchanged (dorsal angulation about 10 degrees). No new fracture.',
          'Conclusion: healing fracture in satisfactory position.',
        ] }),
      lab('f08', '2026-10-26', 'ca', 'f08-laboratori-2026-10-26-ca.pdf', 'Laboratori Clínic Sant Martí (fictici)', [
        ['marker:ck', 'Creatina cinasa (CK)', 98, 'U/L', 26, 192],
        ['marker:crp', 'Proteïna C reactiva (PCR)', 2, 'mg/L', null, 5],
        ['marker:alp', 'Fosfatasa alcalina', 112, 'U/L', null, null],
        ['marker:p1np', 'P1NP', 112, 'µg/L', 15, 59],
        ['marker:ferritin', 'Ferritina', 26, 'µg/L', 15, 150],
        ['marker:haemoglobin', 'Hemoglobina', 127, 'g/L', 120, 155],
        ['marker:vitamin-d', 'Vitamina D (25-OH)', 52, 'nmol/L', 50, 125],
      ]),
      lab('f09', '2026-11-23', 'en', 'f09-lab-2026-11-23-en.pdf', 'Hospital General Laboratory (fictitious)', [
        ['marker:ck', 'Creatine kinase (CK)', 85, 'U/L', 26, 192],
        ['marker:alp', 'Alkaline phosphatase (ALP)', 95, 'U/L', null, null],
        ['marker:p1np', 'P1NP', 71, 'µg/L', 15, 59],
        ['marker:calcium', 'Calcium (total)', 2.36, 'mmol/L', 2.2, 2.6],
      ]),
    ],
    records: [
      { kind: 'episode', target: 'symptom:heavy-menstrual-bleeding', start: '2025-06-01', severity: 'moderate', doc: 'f02', originalText: 'Menstruacions abundants des de juny de 2025' },
      { kind: 'taking', target: 'medication:ferrous-sulfate', start: '2026-06-15', end: '2026-10-15', dose: '200 mg on alternate days', doc: 'f02', originalText: 'sulfat ferrós 200 mg en dies alterns durant 4 mesos' },
      { kind: 'episode', target: 'condition:fracture', start: '2026-09-12', doc: 'f03', originalText: 'closed extra-articular fracture of the right distal radius' },
      { kind: 'episode', target: 'condition:muscle-injury', start: '2026-09-12', end: '2026-10-24', doc: 'f03', originalText: 'contusion of the left rectus femoris with haematoma' },
      { kind: 'episode', target: 'symptom:bone-pain', start: '2026-09-12', end: '2026-10-31', severity: 'severe', doc: 'f03', originalText: 'right wrist swollen and tender over the distal radius' },
      { kind: 'episode', target: 'symptom:swelling', start: '2026-09-12', end: '2026-10-10', severity: 'moderate', doc: 'f03', originalText: 'Left anterior thigh swollen and bruised' },
      { kind: 'episode', target: 'symptom:bruising', start: '2026-09-12', end: '2026-10-03', severity: 'moderate', doc: 'f03', originalText: 'Left anterior thigh swollen and bruised' },
      { kind: 'finding', target: 'FMA38929', date: '2026-09-12', doc: 'f03', text: 'Intramuscular haematoma of about 4 cm in the rectus femoris, no tendon rupture (point-of-care ultrasound).', originalText: 'intramuscular haematoma of about 4 cm in the rectus femoris, no tendon rupture' },
      { kind: 'taking', target: 'medication:ibuprofen', start: '2026-09-12', end: '2026-09-18', dose: '400 mg up to three times a day', doc: 'f03', originalText: 'Ibuprofen 400 mg up to three times a day with food for 7 days' },
      { kind: 'taking', target: 'medication:paracetamol', start: '2026-09-12', end: '2026-10-03', dose: '1 g up to four times a day as needed', doc: 'f03', originalText: 'paracetamol 1 g up to four times a day as needed' },
      { kind: 'finding', target: 'FMA23464', date: '2026-09-12', doc: 'f04', text: 'Transverse extra-articular fracture of the distal radius, about 2 cm above the joint, mild dorsal angulation (about 10 degrees).', originalText: 'transverse fracture of the distal radial metaphysis, about 2 cm proximal to the radiocarpal joint, with mild dorsal angulation (about 10 degrees) and no intra-articular extension' },
      { kind: 'taking', target: 'medication:colecalciferol', start: '2026-09-20', dose: '800 IU daily', note: 'Started after the fracture clinic saw the low vitamin D.' },
      { kind: 'finding', target: 'FMA23464', date: '2026-10-26', doc: 'f07', text: 'Healing distal radius fracture with bridging callus; alignment unchanged.', originalText: 'healing distal radius fracture with bridging callus on the dorsal and volar sides; the fracture line is less distinct. Alignment unchanged' },
    ],
    charts: [
      { title: 'After the fall: muscle and inflammation', markers: ['marker:ck', 'marker:crp'], overlays: ['condition:muscle-injury', 'medication:ibuprofen'] },
      { title: 'Bone healing markers', markers: ['marker:alp', 'marker:p1np'], overlays: ['condition:fracture'] },
      { title: 'Iron and heavy periods', markers: ['marker:ferritin', 'marker:haemoglobin'], overlays: ['symptom:heavy-menstrual-bleeding', 'medication:ferrous-sulfate'] },
    ],
    intro: [
      // Each step sets everything it needs (as-of date, hidden body systems, selection), so they work in any order.
      { text: 'Select the first X-ray (a drawn, synthetic image), as of 12 September 2026 with skin and muscles hidden: the right radius lights up, and the graph shows the radiologist\'s report and the AI observation of the image.',
        action: { type: 'select', doc: 'f04', open: 'f04', asOf: '2026-09-12', hide: ['integumentary', 'muscular'] } },
      { text: 'Trace back her bone pain as of 14 September 2026: each possible explanation lists her results on its path; the fracture and the muscle injury are her own recorded injuries.',
        action: { type: 'traceback', id: 'symptom:bone-pain', dir: 'high', hops: 3, asOf: '2026-09-14' } },
      { text: 'Trace back her high creatine kinase (CK) two days after the fall: the muscle injury and the fracture she recorded are the causes linked to it.',
        action: { type: 'traceback', id: 'marker:ck', dir: 'high', hops: 3, asOf: '2026-09-14' } },
      { text: 'Open Dashboards: CK and CRP jump after the fall and settle; the bone-formation marker P1NP rises while the bone heals (ALP stays in range).',
        action: { type: 'dashboards', asOf: '2026-11-30' } },
      { text: 'Open the query console with a prepared query: documents, the findings read from them, and the bones they are about.',
        action: { type: 'console', example: 'Documents → findings → body parts', asOf: '2026-11-30' } },
      { text: 'Ask the chat (needs an API key): "How is my wrist healing, going by my X-ray reports and bone markers?"',
        action: { type: 'chat', text: 'How is my wrist healing, going by my X-ray reports and bone markers?', asOf: '2026-11-30' } },
    ],
  },
};
