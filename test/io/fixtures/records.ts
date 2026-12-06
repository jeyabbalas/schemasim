/**
 * Hand-written records for the fixture schema in `./schemas`, with the column list a
 * schema-aware caller would derive for them. Every record is valid against the schema;
 * between them they cover the values that are easy to get wrong on the way to a file.
 */

import type { JsonObject } from '../../../src/json.js';
import type { Column } from '../../../src/io/index.js';

export const columns: Column[] = [
  { name: 'participant_id', type: { type: 'string' } },
  { name: 'site_code', type: { type: 'string' } },
  { name: 'consented', type: { type: 'boolean' } },
  { name: 'household_size_text', type: { type: 'string' } },
  { name: 'age', type: { type: 'int32' } },
  { name: 'bmi', type: { type: 'double' } },
  { name: 'smoking_status', type: { type: 'int32' } },
  { name: 'income_band', type: { type: 'int32' } },
  // 0, 1, "." and ".m": a number in some rows and text in others.
  { name: 'education', type: { type: 'json' } },
  { name: 'notes', type: { type: 'string' } },
  {
    name: 'visits',
    type: {
      type: 'list',
      items: {
        type: 'struct',
        fields: [
          { name: 'visit_number', type: { type: 'int32' } },
          { name: 'visit_date', type: { type: 'string' } },
          { name: 'systolic_bp', type: { type: 'int32' } },
        ],
      },
    },
  },
  { name: 'conditions', type: { type: 'list', items: { type: 'int32' } } },
  {
    name: 'address',
    type: {
      type: 'struct',
      fields: [
        { name: 'city', type: { type: 'string' } },
        { name: 'postal_code', type: { type: 'string' } },
        { name: 'rural', type: { type: 'boolean' } },
      ],
    },
  },
];

export const records: JsonObject[] = [
  {
    participant_id: 'P0001', site_code: '001', consented: true, household_size_text: '3',
    age: 54, bmi: 27.4, smoking_status: 0, income_band: 2, education: 1, notes: 'Arrived early.',
    visits: [
      { visit_number: 1, visit_date: '2021-03-04', systolic_bp: 128 },
      { visit_number: 2, visit_date: '2022-03-10', systolic_bp: 131 },
    ],
    conditions: [1], address: { city: 'Port Ellery', postal_code: '04101', rural: false },
  },
  {
    // Sentinels everywhere, a blank income band, no notes, empty lists, no `rural`.
    participant_id: 'P0002', site_code: '007', consented: false, household_size_text: '10',
    age: -888, bmi: -888, smoking_status: 2, income_band: null, education: '.',
    visits: [], conditions: [], address: { city: 'Marrow Bay', postal_code: '00501' },
  },
  {
    participant_id: 'P0003', site_code: '002', consented: true, household_size_text: '1',
    age: -666, bmi: 18.5, smoking_status: -999, income_band: 1, education: '.m',
    notes: 'Said "maybe", then left', visits: [{ visit_number: 1, visit_date: '2020-11-30' }],
    conditions: [2, 4], address: { city: 'Quill, Upper', postal_code: '90210', rural: true },
  },
  {
    participant_id: 'P0004', site_code: '001', consented: true, household_size_text: '4',
    age: 71, bmi: 31.25, smoking_status: 1, income_band: 3, education: 0, notes: 'Line one\nLine two',
    visits: [
      { visit_number: 1, visit_date: '2019-01-15', systolic_bp: -888 },
      { visit_number: 2, visit_date: '2020-01-20', systolic_bp: 144 },
      { visit_number: 3, visit_date: '2021-02-01', systolic_bp: 139 },
    ],
    conditions: [1, 2, 3, 4], address: { city: 'Tern Hollow', postal_code: '12345', rural: true },
  },
  {
    participant_id: 'P0005', site_code: '002', consented: true, household_size_text: '2',
    age: 33, bmi: 22.123456789012345, smoking_status: 0, income_band: 2, education: 1,
    notes: 'Café visit — naïve résumé ☕ 日本語', visits: [], conditions: [3],
    address: { city: 'São Tomé', postal_code: '54321', rural: false },
  },
  {
    // A whole-number BMI in a number column, and padded text.
    participant_id: 'P0006', site_code: '007', consented: false, household_size_text: '6',
    age: 18, bmi: 30, smoking_status: 2, income_band: null, education: 0, notes: '  padded  ',
    visits: [{ visit_number: 1, visit_date: '2023-07-07', systolic_bp: 60 }], conditions: [],
    address: { city: 'Low Fen', postal_code: '00042' },
  },
  {
    // Text that spells a number, with and without leading zeros.
    participant_id: 'P0007', site_code: '007', consented: true, household_size_text: '0',
    age: 110, bmi: 10, smoking_status: 1, income_band: 1, education: 1, notes: '007',
    visits: [], conditions: [4], address: { city: 'Gull Rock', postal_code: '07001', rural: true },
  },
  {
    participant_id: 'P0008', site_code: '001', consented: true, household_size_text: '12',
    age: 45, bmi: 80, smoking_status: 0, income_band: 3, education: '.', notes: 'true',
    visits: [{ visit_number: 1, visit_date: '2022-12-31', systolic_bp: 260 }], conditions: [1, 3],
    address: { city: 'Eastmere', postal_code: '60601', rural: false },
  },
  {
    participant_id: 'P0009', site_code: '002', consented: false, household_size_text: '5',
    age: 62, bmi: 24.9, smoking_status: 1, income_band: 2, education: '.m', notes: 'tab\there',
    visits: [], conditions: [], address: { city: 'Wick', postal_code: '33101' },
  },
  {
    participant_id: 'P0010', site_code: '001', consented: true, household_size_text: '2',
    age: 29, bmi: 19.75, smoking_status: 0, income_band: null, education: 1, notes: '👍 ok',
    visits: [
      { visit_number: 1, visit_date: '2018-05-05', systolic_bp: 117 },
      { visit_number: 2, visit_date: '2019-05-06', systolic_bp: 119 },
      { visit_number: 3, visit_date: '2020-05-07', systolic_bp: 121 },
      { visit_number: 4, visit_date: '2021-05-08' },
      { visit_number: 5, visit_date: '2022-05-09', systolic_bp: 125 },
    ],
    conditions: [2], address: { city: 'Harrow-on-Sea', postal_code: '02139', rural: false },
  },
  {
    participant_id: 'P0011', site_code: '002', consented: true, household_size_text: '3',
    age: 58, bmi: 26.05, smoking_status: 2, income_band: 1, education: 0, notes: '=SUM(A1:A9)',
    visits: [{ visit_number: 1, visit_date: '2021-09-09', systolic_bp: 150 }], conditions: [1, 4],
    address: { city: 'Alder', postal_code: '73301', rural: true },
  },
  {
    participant_id: 'P0012', site_code: '007', consented: false, household_size_text: '1',
    age: 80, bmi: 21.2, smoking_status: -999, income_band: 3, education: 1, notes: '{"k": [1, 2]}',
    visits: [], conditions: [3, 1], address: { city: 'North Vale', postal_code: '99501' },
  },
  {
    participant_id: 'P0013', site_code: '001', consented: true, household_size_text: '7',
    age: 41, bmi: 35.5, smoking_status: 1, income_band: 2, education: '.', notes: "O'Neil; follow up, please",
    visits: [{ visit_number: 2, visit_date: '2020-02-29', systolic_bp: 135 }], conditions: [],
    address: { city: 'Saint-Rémy', postal_code: '10001', rural: false },
  },
  {
    participant_id: 'P0014', site_code: '002', consented: true, household_size_text: '2',
    age: 67, bmi: 28.8, smoking_status: 0, income_band: null, education: '.m',
    visits: [{ visit_number: 1, visit_date: '2017-08-21', systolic_bp: 142 }], conditions: [1],
    address: { city: 'Fennick', postal_code: '85001', rural: true },
  },
  {
    participant_id: 'P0015', site_code: '001', consented: false, household_size_text: '4',
    age: 23, bmi: 17.3, smoking_status: 2, income_band: 1, education: 0, notes: '-5',
    visits: [], conditions: [2, 3], address: { city: 'Lowry', postal_code: '48201' },
  },
  {
    participant_id: 'P0016', site_code: '007', consented: true, household_size_text: '3',
    age: 50, bmi: 25, smoking_status: 0, income_band: 2, education: 1, notes: '<b>bold</b> & more',
    visits: [
      { visit_number: 1, visit_date: '2022-01-01', systolic_bp: 110 },
      { visit_number: 3, visit_date: '2024-01-01', systolic_bp: -888 },
    ],
    conditions: [4], address: { city: 'Brackwater', postal_code: '70112', rural: false },
  },
  {
    participant_id: 'P0017', site_code: '002', consented: true, household_size_text: '8',
    age: 36, bmi: 23.4, smoking_status: 1, income_band: 3, education: 0, notes: '1e5',
    visits: [], conditions: [], address: { city: 'Yarrow', postal_code: '15201', rural: true },
  },
  {
    participant_id: 'P0018', site_code: '001', consented: false, household_size_text: '1',
    age: -888, bmi: 29.9, smoking_status: 2, income_band: null, education: '.',
    visits: [{ visit_number: 1, visit_date: '2023-03-03' }], conditions: [1, 2],
    address: { city: 'Corbel', postal_code: '94102' },
  },
  {
    participant_id: 'P0019', site_code: '007', consented: true, household_size_text: '2',
    age: 77, bmi: 33.3, smoking_status: 1, income_band: 1, education: 1, notes: 'x',
    visits: [{ visit_number: 4, visit_date: '2016-06-16', systolic_bp: 158 }], conditions: [1, 2, 4],
    address: { city: 'Ives', postal_code: '20001', rural: false },
  },
  {
    participant_id: 'P0020', site_code: '002', consented: true, household_size_text: '5',
    age: 19, bmi: 20.6, smoking_status: 0, income_band: 2, education: 0, notes: 'null',
    visits: [], conditions: [3], address: { city: 'Dunmere', postal_code: '30301', rural: true },
  },
];
