export interface DatasetPresetQuery {
  label: string;
  sql: string;
}

export interface DatasetDefinition {
  id: string;
  name: string;
  tableName: string;
  description: string;
  columns: { key: string; label: string }[];
  rows: (string | number | boolean | null)[][];
  presets: DatasetPresetQuery[];
}

export const DATASETS: DatasetDefinition[] = [
  {
    id: 'sensors',
    name: 'Sensor readings',
    tableName: 'sensors',
    description: 'Environmental chamber readings with nullable calibration notes for testing numeric range and IS NULL predicates.',
    columns: [
      { key: 'sensor_id', label: 'sensor_id' },
      { key: 'station', label: 'station' },
      { key: 'region', label: 'region' },
      { key: 'column1', label: 'column1' },
      { key: 'column2', label: 'column2' },
      { key: 'humidity_pct', label: 'humidity_pct' },
      { key: 'status', label: 'status' },
      { key: 'recorded_at', label: 'recorded_at' },
    ],
    rows: [
      ['SN-0101', 'Bay North A', 'west', 12.4, null, 41.2, 'nominal', '2026-12-01'],
      ['SN-0102', 'Bay North B', 'west', 13.8, null, 43.0, 'nominal', '2026-12-01'],
      ['SN-0103', 'Cold Vault 1', 'north', 4.2, 'Defrost cycle complete', 62.5, 'nominal', '2026-12-02'],
      ['SN-0104', 'Cold Vault 2', 'north', 11.9, null, 58.1, 'nominal', '2026-12-02'],
      ['SN-0105', 'Dry Kiln A', 'south', 28.6, 'High airflow check', 22.4, 'warning', '2026-12-03'],
      ['SN-0106', 'Bay East C', 'east', 13.1, null, 47.8, 'nominal', '2026-12-03'],
      ['SN-0107', 'Intake Duct 4', 'west', 16.5, null, 49.0, 'nominal', '2026-12-04'],
      ['SN-0108', 'Roof Relay 2', 'east', 9.7, null, 54.3, 'nominal', '2026-12-04'],
      ['SN-0109', 'Cold Vault 3', 'north', 6.4, 'Sensor recalibrated', 64.0, 'nominal', '2026-12-05'],
      ['SN-0110', 'Pump Room 1', 'south', 24.3, null, 38.7, 'warning', '2026-12-05'],
      ['SN-0111', 'Lab Bench 7', 'east', 13.6, 'Filter replaced', 44.5, 'nominal', '2026-12-06'],
      ['SN-0112', 'Bay South D', 'south', 19.2, null, 35.2, 'nominal', '2026-12-06'],
      ['SN-0113', 'Chiller Line 1', 'north', 8.3, null, 60.4, 'nominal', '2026-12-07'],
      ['SN-0114', 'Chiller Line 2', 'north', 7.9, 'Valve inspected', 59.8, 'nominal', '2026-12-07'],
      ['SN-0115', 'Bay West E', 'west', 13.8, 'Baseline verified', 45.6, 'nominal', '2026-12-08'],
      ['SN-0116', 'Annex Rack 3', 'east', 22.1, null, 40.9, 'nominal', '2026-12-08'],
      ['SN-0117', 'Basement Sump', 'north', 10.5, null, 71.2, 'warning', '2026-12-09'],
      ['SN-0118', 'Dry Kiln B', 'south', 31.4, 'Thermal cutoff test', 19.5, 'alert', '2026-12-09'],
      ['SN-0119', 'Roof Relay 5', 'west', 12.9, null, 52.1, 'nominal', '2026-12-10'],
      ['SN-0120', 'Intake Duct 1', 'east', 14.2, null, 48.3, 'nominal', '2026-12-10'],
      ['SN-0121', 'Bay North C', 'north', 13.4, null, 46.7, 'nominal', '2026-12-11'],
      ['SN-0122', 'Lab Bench 2', 'west', 20.8, 'Humidity drift logged', 55.4, 'nominal', '2026-12-11'],
      ['SN-0123', 'Pump Room 2', 'south', 25.9, 'Bearing noise noted', 36.1, 'warning', '2026-12-12'],
      ['SN-0124', 'Annex Rack 1', 'east', 11.2, null, 42.3, 'nominal', '2026-12-12'],
      ['SN-0125', 'Cold Vault 4', 'north', 5.8, null, 63.7, 'nominal', '2026-12-13'],
      ['SN-0126', 'Bay West A', 'west', 17.6, null, 44.0, 'nominal', '2026-12-13'],
      ['SN-0127', 'Intake Duct 2', 'south', 21.5, null, 33.8, 'nominal', '2026-12-14'],
      ['SN-0128', 'Chiller Line 3', 'north', 9.1, 'Glycol topped up', 61.9, 'nominal', '2026-12-14'],
      ['SN-0129', 'Roof Relay 1', 'east', 13.7, null, 51.0, 'nominal', '2026-12-15'],
      ['SN-0130', 'Lab Bench 9', 'west', 18.3, null, 43.4, 'nominal', '2026-12-15'],
      ['SN-0131', 'Bay South A', 'south', 27.0, null, 29.8, 'warning', '2026-12-16'],
      ['SN-0132', 'Annex Rack 4', 'east', 15.9, 'Firmware updated', 41.7, 'nominal', '2026-12-16'],
      ['SN-0133', 'Basement Pipe', 'north', 12.1, null, 68.4, 'nominal', '2026-12-17'],
      ['SN-0134', 'Dry Kiln C', 'south', 29.8, null, 21.0, 'alert', '2026-12-17'],
      ['SN-0135', 'Bay West B', 'west', 11.4, null, 46.2, 'nominal', '2026-12-18'],
      ['SN-0136', 'Chiller Line 4', 'north', 8.8, null, 60.1, 'nominal', '2026-12-18'],
      ['SN-0137', 'Roof Relay 3', 'east', 13.0, 'Seal inspected', 53.5, 'nominal', '2026-12-19'],
      ['SN-0138', 'Pump Room 3', 'south', 23.4, null, 37.9, 'nominal', '2026-12-19'],
      ['SN-0139', 'Lab Bench 4', 'west', 14.9, null, 45.1, 'nominal', '2026-12-20'],
      ['SN-0140', 'Annex Rack 2', 'east', 12.6, null, 40.5, 'nominal', '2026-12-20'],
    ],
    presets: [
      {
        label: 'Filter <= 13.8 & IS NULL',
        sql: 'SELECT * FROM table WHERE column1 <= 13.8 AND column2 IS NULL',
      },
      {
        label: 'Aggregate by region',
        sql: 'SELECT region, COUNT(*) AS sensors, ROUND(AVG(column1), 2) AS avg_col1, MAX(humidity_pct) AS peak_humidity FROM table GROUP BY region ORDER BY avg_col1 DESC',
      },
      {
        label: 'LIKE Cold Vault',
        sql: "SELECT sensor_id, station, column1, column2 FROM table WHERE station LIKE 'Cold%' ORDER BY column1 ASC",
      },
      {
        label: 'Non-null notes only',
        sql: 'SELECT sensor_id, station, column1, column2, status FROM table WHERE column2 IS NOT NULL ORDER BY recorded_at DESC',
      },
      {
        label: 'Warnings & alerts',
        sql: "SELECT * FROM table WHERE status IN ('warning', 'alert') ORDER BY column1 DESC",
      },
    ],
  },
  {
    id: 'orders',
    name: 'Order ledger',
    tableName: 'orders',
    description: 'B2B hardware fulfillment orders with optional discount codes and shipment states.',
    columns: [
      { key: 'order_id', label: 'order_id' },
      { key: 'customer', label: 'customer' },
      { key: 'category', label: 'category' },
      { key: 'region', label: 'region' },
      { key: 'amount', label: 'amount' },
      { key: 'discount_code', label: 'discount_code' },
      { key: 'status', label: 'status' },
      { key: 'order_date', label: 'order_date' },
    ],
    rows: [
      ['ORD-4091', 'Northwind Robotics', 'Optics', 'west', 4820.5, 'Q4PARTNER', 'shipped', '2026-12-01'],
      ['ORD-4092', 'Helios Lab Systems', 'Sensors', 'east', 1290.0, null, 'shipped', '2026-12-02'],
      ['ORD-4093', 'Cascade Instruments', 'Valves', 'west', 845.25, null, 'pending', '2026-12-02'],
      ['ORD-4094', 'Brampton Controls', 'Optics', 'north', 6120.0, 'VOLUME10', 'shipped', '2026-12-03'],
      ['ORD-4095', 'Redwood Bioprocess', 'Sensors', 'south', 2310.75, null, 'processing', '2026-12-04'],
      ['ORD-4096', 'Meridian Photonics', 'Optics', 'east', 9400.0, 'ANNUAL15', 'shipped', '2026-12-05'],
      ['ORD-4097', 'Alpen Automation', 'Valves', 'north', 720.0, null, 'pending', '2026-12-05'],
      ['ORD-4098', 'Harbor Cryogenics', 'Sensors', 'east', 3180.4, null, 'shipped', '2026-12-06'],
      ['ORD-4099', 'Sienna Microfluidics', 'Pumps', 'west', 5400.0, 'Q4PARTNER', 'shipped', '2026-12-07'],
      ['ORD-4100', 'Veridian Energy', 'Pumps', 'south', 2890.0, null, 'cancelled', '2026-12-08'],
      ['ORD-4101', 'Kestrel Aerospace', 'Optics', 'west', 12450.0, 'ANNUAL15', 'shipped', '2026-12-08'],
      ['ORD-4102', 'Cobalt Medical', 'Sensors', 'north', 1940.0, null, 'processing', '2026-12-09'],
      ['ORD-4103', 'Granite Foundry', 'Valves', 'south', 610.5, null, 'shipped', '2026-12-10'],
      ['ORD-4104', 'Tundra Telemetry', 'Sensors', 'north', 4110.0, 'VOLUME10', 'shipped', '2026-12-11'],
      ['ORD-4105', 'Pinecone Labs', 'Pumps', 'west', 1525.0, null, 'pending', '2026-12-12'],
      ['ORD-4106', 'Summit Imaging', 'Optics', 'east', 7820.0, null, 'shipped', '2026-12-13'],
      ['ORD-4107', 'Dune Robotics', 'Valves', 'south', 980.0, null, 'processing', '2026-12-14'],
      ['ORD-4108', 'Fjord Sensors', 'Sensors', 'north', 2670.25, 'Q4PARTNER', 'shipped', '2026-12-15'],
      ['ORD-4109', 'Opal Fabrication', 'Pumps', 'east', 3990.0, null, 'shipped', '2026-12-16'],
      ['ORD-4110', 'Verve Diagnostics', 'Sensors', 'west', 1820.0, null, 'pending', '2026-12-17'],
    ],
    presets: [
      {
        label: 'No discount >= $2,000',
        sql: 'SELECT * FROM table WHERE amount >= 2000 AND discount_code IS NULL ORDER BY amount DESC',
      },
      {
        label: 'Revenue by category',
        sql: 'SELECT category, COUNT(*) AS orders, ROUND(SUM(amount), 2) AS revenue, ROUND(AVG(amount), 2) AS avg_order FROM table GROUP BY category ORDER BY revenue DESC',
      },
      {
        label: 'Pending or processing',
        sql: "SELECT order_id, customer, amount, status, order_date FROM table WHERE status IN ('pending', 'processing') ORDER BY order_date ASC",
      },
      {
        label: 'Discount usage summary',
        sql: "SELECT COALESCE(discount_code, '(none)') AS code, COUNT(*) AS orders, ROUND(SUM(amount), 2) AS total FROM table GROUP BY 1 ORDER BY total DESC",
      },
    ],
  },
  {
    id: 'inventory',
    name: 'Part inventory',
    tableName: 'inventory',
    description: 'Warehouse SKU stock sheet with supplier notes and unit pricing for fast filtering.',
    columns: [
      { key: 'sku', label: 'sku' },
      { key: 'part_name', label: 'part_name' },
      { key: 'category', label: 'category' },
      { key: 'unit_price', label: 'unit_price' },
      { key: 'stock_qty', label: 'stock_qty' },
      { key: 'warehouse', label: 'warehouse' },
      { key: 'supplier_note', label: 'supplier_note' },
      { key: 'active', label: 'active' },
    ],
    rows: [
      ['PT-101', 'Thermal Probe K-Type', 'Sensors', 12.5, 420, 'CHI-1', null, true],
      ['PT-102', 'Optical Lens 25mm', 'Optics', 84.0, 65, 'SFO-2', 'Lead time 3 weeks', true],
      ['PT-103', 'Brass Check Valve 1/2"', 'Valves', 9.8, 180, 'CHI-1', null, true],
      ['PT-104', 'Micro Diaphragm Pump', 'Pumps', 142.0, 18, 'EWR-1', 'Reorder pending', true],
      ['PT-105', 'Pressure Transducer', 'Sensors', 38.75, 95, 'SFO-2', null, true],
      ['PT-106', 'Silicone Gasket Ring', 'Seals', 2.4, 1400, 'CHI-1', null, true],
      ['PT-107', 'Laser Diode Module', 'Optics', 112.5, 12, 'EWR-1', 'Allocation limit', true],
      ['PT-108', 'PTFE Solenoid Valve', 'Valves', 54.0, 44, 'SFO-2', null, true],
      ['PT-109', 'Humidity Element HR', 'Sensors', 13.8, 260, 'CHI-1', null, true],
      ['PT-110', 'Legacy Flow Switch', 'Valves', 27.0, 8, 'EWR-1', 'End of life', false],
      ['PT-111', 'Stainless Fitting 8mm', 'Seals', 4.9, 640, 'CHI-1', null, true],
      ['PT-112', 'Peristaltic Head V2', 'Pumps', 68.5, 31, 'SFO-2', null, true],
      ['PT-113', 'IR Photodiode Array', 'Optics', 46.2, 52, 'EWR-1', null, true],
      ['PT-114', 'Viton O-Ring Pack', 'Seals', 11.0, 310, 'SFO-2', null, true],
      ['PT-115', 'Thermistor NTC 10K', 'Sensors', 3.25, 980, 'CHI-1', null, true],
    ],
    presets: [
      {
        label: 'Price <= 13.8 & no note',
        sql: 'SELECT * FROM table WHERE unit_price <= 13.8 AND supplier_note IS NULL ORDER BY unit_price ASC',
      },
      {
        label: 'Inventory value by category',
        sql: 'SELECT category, COUNT(*) AS skus, SUM(stock_qty) AS total_units, ROUND(SUM(unit_price * stock_qty), 2) AS stock_value FROM table GROUP BY category ORDER BY stock_value DESC',
      },
      {
        label: 'Low stock (< 50 units)',
        sql: 'SELECT sku, part_name, stock_qty, warehouse, supplier_note FROM table WHERE stock_qty < 50 ORDER BY stock_qty ASC',
      },
    ],
  },
];

export const DEFAULT_RAW_HTML_DEMO = `<table data-action="query-table" data-table-name="readings">
  <thead>
    <tr>
      <th>sensor_id</th>
      <th>column1</th>
      <th>column2</th>
      <th>location</th>
    </tr>
  </thead>
  <tbody>
    <tr>
      <td>SN-01</td>
      <td>12.4</td>
      <td></td>
      <td>North Bay</td>
    </tr>
    <tr>
      <td>SN-02</td>
      <td>13.8</td>
      <td></td>
      <td>West Rack</td>
    </tr>
    <tr>
      <td>SN-03</td>
      <td>19.2</td>
      <td>Calibrated</td>
      <td>South Kiln</td>
    </tr>
    <tr>
      <td>SN-04</td>
      <td>9.6</td>
      <td>NULL</td>
      <td>Cold Vault</td>
    </tr>
    <tr>
      <td>SN-05</td>
      <td>13.1</td>
      <td>Seal check</td>
      <td>East Relay</td>
    </tr>
    <tr>
      <td>SN-06</td>
      <td>6.8</td>
      <td></td>
      <td>Cold Vault</td>
    </tr>
    <tr>
      <td>SN-07</td>
      <td>24.5</td>
      <td></td>
      <td>Pump Room</td>
    </tr>
    <tr>
      <td>SN-08</td>
      <td>11.7</td>
      <td></td>
      <td>North Bay</td>
    </tr>
  </tbody>
</table>`;
