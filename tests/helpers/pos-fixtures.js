/**
 * TEST FIXTURE. A made-up restaurant's Saturday, 2026-10-24, as each POS
 * would send it. Every name, dish, amount and id here is invented; none of it
 * is a real restaurant, person or account. It is the same evening as
 * TOAST_SAME_DAY in tests/pos-canonical.test.js (copied here so the adapter
 * tests can compare against it): four paid checks, one check canceled
 * before it was sent, three clock-ins.
 *
 *   net 294.69, tax 30.20, tips 41.90, discounts 15.30, voids 42.00,
 *   guests 9, labor 18.75 hours, 368.26 pay
 *
 * Field names in each vendor fixture follow the adapter's header comment,
 * which says which names are confirmed and which are not.
 */

export const TZ = 'America/Los_Angeles';
export const DATE = '2026-10-24';
export const PEOPLE = [{ id: 'TM-ana', first: 'Ana', last: 'Ruiz' }, { id: 'TM-ben', first: 'Ben', last: 'Cho' }, { id: 'TM-dee', first: 'Dee', last: 'Park' }];
export const PINNED = { date: '2026-10-24', orders: 4, guests: 9, net: 294.69, tax: 30.2, tips: 41.9, discounts: 15.3, voids: 42, comps: 0, laborHours: 18.75, laborCost: 368.26 };

/* --------------------------------------------------------------- Toast */
export const TOAST_SAME_DAY = {
  tz: TZ, date: DATE,
  refs: {
    employees: PEOPLE.map((p) => ({ guid: p.id, firstName: p.first, lastName: p.last })),
    jobs: [{ guid: 'job-server', title: 'Server' }, { guid: 'job-cook', title: 'Line Cook' }],
    diningOptions: [{ guid: 'do-in', name: 'Dine In' }, { guid: 'do-out', name: 'Take Out' }, { guid: 'do-dd', name: 'DoorDash Delivery' }],
    salesCategories: [{ guid: 'sc-food', name: 'Food' }, { guid: 'sc-wine', name: 'Wine' }],
  },
  orders: [
    { guid: 'toast-1', openedDate: '2026-10-25T00:10:00.000+0000', closedDate: '2026-10-25T01:22:00.000+0000', numberOfGuests: 2, server: { guid: 'TM-ana' }, diningOption: { guid: 'do-in' },
      checks: [{ amount: 71.99, taxAmount: 7.38, paidDate: '2026-10-25T01:22:00.000+0000', appliedDiscounts: [],
        selections: [
          { displayName: 'Grilled Salmon', quantity: 2, price: 56, preDiscountPrice: 56, salesCategory: { guid: 'sc-food' }, fulfillmentStatus: 'SENT', createdDate: '2026-10-25T00:10:00.000+0000' },
          { displayName: 'Glass of Pinot', quantity: 1, price: 15.99, preDiscountPrice: 15.99, salesCategory: { guid: 'sc-wine' }, fulfillmentStatus: 'SENT', createdDate: '2026-10-25T00:10:00.000+0000' },
        ],
        payments: [{ guid: 'pay-1', paidDate: '2026-10-25T01:22:00.000+0000', amount: 79.37, tipAmount: 14.4 }] }] },
    { guid: 'toast-2', openedDate: '2026-10-25T01:05:00.000+0000', closedDate: '2026-10-25T02:35:30.000+0000', numberOfGuests: 4, server: { guid: 'TM-ben' }, diningOption: { guid: 'do-in' },
      checks: [{ amount: 137.7, taxAmount: 14.11, paidDate: '2026-10-25T02:35:30.000+0000', appliedDiscounts: [{ discountAmount: 15.3 }],
        selections: [
          { displayName: 'Ribeye Steak', quantity: 2, price: 75.6, preDiscountPrice: 84, salesCategory: { guid: 'sc-food' }, fulfillmentStatus: 'SENT', createdDate: '2026-10-25T01:05:00.000+0000' },
          { displayName: 'House Burger', quantity: 2, price: 34.2, preDiscountPrice: 38, salesCategory: { guid: 'sc-food' }, fulfillmentStatus: 'SENT', createdDate: '2026-10-25T01:05:00.000+0000' },
          { displayName: 'Glass of Pinot', quantity: 2, price: 27.9, preDiscountPrice: 31, salesCategory: { guid: 'sc-wine' }, fulfillmentStatus: 'SENT', createdDate: '2026-10-25T01:05:00.000+0000' },
        ],
        payments: [
          { guid: 'pay-2a', paidDate: '2026-10-25T02:34:00.000+0000', amount: 75.9, tipAmount: 12 },
          { guid: 'pay-2b', paidDate: '2026-10-25T02:35:30.000+0000', amount: 75.91, tipAmount: 15.5 },
        ] }] },
    { guid: 'toast-3', openedDate: '2026-10-25T01:40:00.000+0000', closedDate: '2026-10-25T01:58:00.000+0000', numberOfGuests: 1, server: { guid: 'TM-ana' }, diningOption: { guid: 'do-out' },
      checks: [{ amount: 33, taxAmount: 3.38, paidDate: '2026-10-25T01:58:00.000+0000', appliedDiscounts: [],
        selections: [
          { displayName: 'House Burger', quantity: 1, price: 19, preDiscountPrice: 19, salesCategory: { guid: 'sc-food' }, fulfillmentStatus: 'SENT', createdDate: '2026-10-25T01:40:00.000+0000' },
          { displayName: 'Caesar Salad', quantity: 1, price: 14, preDiscountPrice: 14, salesCategory: { guid: 'sc-food' }, fulfillmentStatus: 'SENT', createdDate: '2026-10-25T01:40:00.000+0000' },
        ],
        payments: [{ guid: 'pay-3', paidDate: '2026-10-25T01:58:00.000+0000', amount: 36.38, tipAmount: 0, refund: { refundAmount: 14, refundDate: '2026-10-25T02:10:00.000+0000' } }] }] },
    { guid: 'toast-4', openedDate: '2026-10-25T02:15:00.000+0000', closedDate: '2026-10-25T02:40:00.000+0000', numberOfGuests: 2, server: { guid: 'TM-ben' }, diningOption: { guid: 'do-dd' },
      checks: [{ amount: 52, taxAmount: 5.33, paidDate: '2026-10-25T02:40:00.000+0000', appliedDiscounts: [],
        selections: [
          { displayName: 'Mushroom Risotto', quantity: 1, price: 24, preDiscountPrice: 24, salesCategory: { guid: 'sc-food' }, fulfillmentStatus: 'SENT', createdDate: '2026-10-25T02:15:00.000+0000' },
          { displayName: 'Grilled Salmon', quantity: 1, price: 28, preDiscountPrice: 28, salesCategory: { guid: 'sc-food' }, fulfillmentStatus: 'SENT', createdDate: '2026-10-25T02:15:00.000+0000' },
        ],
        payments: [{ guid: 'pay-4', paidDate: '2026-10-25T02:40:00.000+0000', amount: 57.33, tipAmount: 0 }] }] },
    { guid: 'toast-5', openedDate: '2026-10-25T03:00:00.000+0000', voided: true, numberOfGuests: 2, diningOption: { guid: 'do-in' },
      checks: [{ amount: 42, voided: true, selections: [{ displayName: 'Ribeye Steak', quantity: 1, price: 42, preDiscountPrice: 42, salesCategory: { guid: 'sc-food' }, fulfillmentStatus: 'NEW' }], payments: [] }] },
  ],
  timeEntries: [
    { employeeReference: { guid: 'TM-ana' }, jobReference: { guid: 'job-server' }, inDate: '2026-10-24T23:30:00.000+0000', outDate: '2026-10-25T05:30:00.000+0000', regularHours: 6, overtimeHours: 0, hourlyWage: 16.5 },
    { employeeReference: { guid: 'TM-ben' }, jobReference: { guid: 'job-server' }, inDate: '2026-10-25T00:00:00.000+0000', outDate: '2026-10-25T05:15:00.000+0000', regularHours: 5.25, overtimeHours: 0, hourlyWage: 16.5 },
    { employeeReference: { guid: 'TM-dee' }, jobReference: { guid: 'job-cook' }, inDate: '2026-10-24T22:00:00.000+0000', outDate: '2026-10-25T06:00:00.000+0000', regularHours: 7.5, overtimeHours: 0, hourlyWage: 24.35 },
  ],
};

/* -------------------------------------------------------------- Clover */
const ms = (iso) => Date.parse(iso);
const unit = (name, itemId, price, discount = 0) => ({ id: `li-${name}-${itemId}`, name, price, item: { id: itemId }, ...(discount ? { discounts: { elements: [{ id: 'd', name: 'Ten off', amount: -discount }] } } : {}) });
export const CLOVER_SAME_DAY = {
  tz: TZ, date: DATE,
  employees: PEOPLE.map((p) => ({ id: p.id, name: `${p.first} ${p.last}`, role: 'EMPLOYEE' })),
  categories: { 'it-salmon': 'Food', 'it-ribeye': 'Food', 'it-burger': 'Food', 'it-caesar': 'Food', 'it-risotto': 'Food', 'it-pinot': 'Wine' },
  orders: [
    { id: 'CLV1', currency: 'USD', state: 'locked', createdTime: ms('2026-10-25T00:10:00Z'), employee: { id: 'TM-ana' }, orderType: { label: 'Dine In' }, total: 7937,
      lineItems: { elements: [unit('Grilled Salmon', 'it-salmon', 2800), unit('Grilled Salmon', 'it-salmon', 2800), unit('Glass of Pinot', 'it-pinot', 1599)] } },
    { id: 'CLV2', currency: 'USD', state: 'locked', createdTime: ms('2026-10-25T01:05:00Z'), employee: { id: 'TM-ben' }, orderType: { label: 'Dine In' }, total: 15181,
      lineItems: { elements: [unit('Ribeye Steak', 'it-ribeye', 4200, 420), unit('Ribeye Steak', 'it-ribeye', 4200, 420), unit('House Burger', 'it-burger', 1900, 190), unit('House Burger', 'it-burger', 1900, 190), unit('Glass of Pinot', 'it-pinot', 1550, 155), unit('Glass of Pinot', 'it-pinot', 1550, 155)] } },
    { id: 'CLV3', currency: 'USD', state: 'locked', createdTime: ms('2026-10-25T01:40:00Z'), employee: { id: 'TM-ana' }, orderType: { label: 'To Go' }, total: 3638,
      lineItems: { elements: [unit('House Burger', 'it-burger', 1900), unit('Caesar Salad', 'it-caesar', 1400)] } },
    { id: 'CLV4', currency: 'USD', state: 'locked', createdTime: ms('2026-10-25T02:15:00Z'), employee: { id: 'TM-ben' }, orderType: { label: 'DoorDash Delivery' }, total: 5733,
      lineItems: { elements: [unit('Mushroom Risotto', 'it-risotto', 2400), unit('Grilled Salmon', 'it-salmon', 2800)] } },
    { id: 'CLV5', currency: 'USD', state: 'open', deleted: true, createdTime: ms('2026-10-25T03:00:00Z'), orderType: { label: 'Dine In' },
      lineItems: { elements: [unit('Ribeye Steak', 'it-ribeye', 4200)] } },
  ],
  payments: [
    { id: 'CP1', order: { id: 'CLV1' }, result: 'SUCCESS', amount: 7937, tipAmount: 1440, taxAmount: 738, createdTime: ms('2026-10-25T01:22:00Z'), employee: { id: 'TM-ana' } },
    { id: 'CP2a', order: { id: 'CLV2' }, result: 'SUCCESS', amount: 7590, tipAmount: 1200, taxAmount: 705, createdTime: ms('2026-10-25T02:34:00Z'), employee: { id: 'TM-ben' } },
    { id: 'CP2b', order: { id: 'CLV2' }, result: 'SUCCESS', amount: 7591, tipAmount: 1550, taxAmount: 706, createdTime: ms('2026-10-25T02:35:30Z'), employee: { id: 'TM-ben' } },
    { id: 'CP2x', order: { id: 'CLV2' }, result: 'FAIL', amount: 15181, tipAmount: 9999, taxAmount: 1411, createdTime: ms('2026-10-25T02:33:00Z') }, // declined: never counted
    { id: 'CP3', order: { id: 'CLV3' }, result: 'SUCCESS', amount: 3638, tipAmount: 0, taxAmount: 338, createdTime: ms('2026-10-25T01:58:00Z'), refunds: { elements: [{ id: 'CR3', amount: 1400, createdTime: ms('2026-10-25T02:10:00Z') }] } },
    { id: 'CP4', order: { id: 'CLV4' }, result: 'SUCCESS', amount: 5733, tipAmount: 0, taxAmount: 533, createdTime: ms('2026-10-25T02:40:00Z') },
  ],
  shifts: [
    { id: 'S1', employee: { id: 'TM-ana' }, inTime: ms('2026-10-24T23:30:00Z'), outTime: ms('2026-10-25T05:30:00Z') },
    { id: 'S2', employee: { id: 'TM-ben' }, inTime: ms('2026-10-25T00:00:00Z'), outTime: ms('2026-10-25T05:15:00Z') },
    { id: 'S3', employee: { id: 'TM-dee' }, inTime: ms('2026-10-24T22:00:00Z'), outTime: ms('2026-10-25T06:00:00Z'), overrideOutTime: ms('2026-10-25T05:30:00Z') },
  ],
};

/* ---------------------------------------------------------- Lightspeed */
const sl = (name, group, quantity, net, tax, discount = '0.00') => ({ name, quantity: String(quantity), totalNetAmountWithoutTax: net, taxAmount: tax, discountAmount: discount, accountingGroup: { name: group }, voided: false });
export const LIGHTSPEED_SAME_DAY = {
  tz: TZ, date: DATE,
  staff: PEOPLE.map((p, i) => ({ id: 101 + i, firstName: p.first, lastName: p.last })),
  sales: [
    { accountReference: 'A-1001', type: 'SALE', timeOfOpening: '2026-10-24T17:10:00-07:00', timeOfCloseAndPaid: '2026-10-24T18:22:00-07:00', nbCovers: 2, tableNumber: 4, staffId: 101, staffName: 'Ana Ruiz', dineIn: true,
      salesLines: [sl('Grilled Salmon', 'Food', 2, '56.00', '5.74'), sl('Glass of Pinot', 'Wine', 1, '15.99', '1.64')],
      payments: [{ uuid: 'LP1', netAmountWithTax: '79.37', tip: '14.40', paymentDate: '2026-10-24T18:22:00-07:00' }] },
    { accountReference: 'A-1002', type: 'SALE', timeOfOpening: '2026-10-24T18:05:00-07:00', timeOfCloseAndPaid: '2026-10-24T19:35:30-07:00', nbCovers: 4, tableNumber: 7, staffId: 102, staffName: 'Ben Cho', dineIn: true,
      salesLines: [sl('Ribeye Steak', 'Food', 2, '75.60', '7.75', '8.40'), sl('House Burger', 'Food', 2, '34.20', '3.51', '3.80'), sl('Glass of Pinot', 'Wine', 2, '27.90', '2.85', '3.10')],
      payments: [{ uuid: 'LP2a', netAmountWithTax: '75.90', tip: '12.00', paymentDate: '2026-10-24T19:34:00-07:00' }, { uuid: 'LP2b', netAmountWithTax: '75.91', tip: '15.50', paymentDate: '2026-10-24T19:35:30-07:00' }] },
    { accountReference: 'A-1003', type: 'SALE', timeOfOpening: '2026-10-24T18:40:00-07:00', timeOfCloseAndPaid: '2026-10-24T18:58:00-07:00', nbCovers: 1, tableNumber: 0, staffId: 101, staffName: 'Ana Ruiz', dineIn: false,
      salesLines: [sl('House Burger', 'Food', 1, '19.00', '1.95'), sl('Caesar Salad', 'Food', 1, '14.00', '1.43')],
      payments: [{ uuid: 'LP3', netAmountWithTax: '36.38', tip: '0', paymentDate: '2026-10-24T18:58:00-07:00' }, { uuid: 'LP3r', netAmountWithTax: '-14.00', tip: '0', paymentDate: '2026-10-24T19:10:00-07:00' }] },
    { accountReference: 'A-1004', type: 'SALE', timeOfOpening: '2026-10-24T19:15:00-07:00', timeOfCloseAndPaid: '2026-10-24T19:40:00-07:00', nbCovers: 2, tableNumber: 0, staffId: 102, staffName: 'Ben Cho', dineIn: false, source: 'DoorDash',
      salesLines: [sl('Mushroom Risotto', 'Food', 1, '24.00', '2.46'), sl('Grilled Salmon', 'Food', 1, '28.00', '2.87')],
      payments: [{ uuid: 'LP4', netAmountWithTax: '57.33', tip: '0.00', paymentDate: '2026-10-24T19:40:00-07:00' }] },
    { accountReference: 'A-1005', type: 'SALE', cancelled: true, timeOfOpening: '2026-10-24T20:00:00-07:00', nbCovers: 2, dineIn: true,
      salesLines: [sl('Ribeye Steak', 'Food', 1, '42.00', '4.31')], payments: [] },
    { accountReference: 'A-9001', type: 'TRANSFER', timeOfOpening: '2026-10-24T20:10:00-07:00', salesLines: [sl('Glass of Pinot', 'Wine', 1, '15.99', '1.64')] }, // not a sale
  ],
  shifts: [
    { staffId: 101, role: 'Server', clockIn: '2026-10-24T16:30:00-07:00', clockOut: '2026-10-24T22:30:00-07:00', hourlyRate: '16.50' },
    { staffId: 102, role: 'Server', clockIn: '2026-10-24T17:00:00-07:00', clockOut: '2026-10-24T22:15:00-07:00', hourlyRate: '16.50' },
    { staffId: 103, role: 'Line Cook', clockIn: '2026-10-24T15:00:00-07:00', clockOut: '2026-10-24T22:30:00-07:00', hourlyRate: '24.35' },
  ],
};

/* --------------------------------------------------------------- Revel */
const ri = (order, product_name, product_class_name, quantity, price, pure_sales, discount_amount = '0.00', voided = false) => ({ order: `/resources/Order/${order}/`, product_name, product_class_name, quantity, price, pure_sales, discount_amount, voided });
export const REVEL_SAME_DAY = {
  tz: TZ, date: DATE,
  employees: PEOPLE.map((p, i) => ({ id: 11 + i, first_name: p.first, last_name: p.last })),
  orders: [
    { id: 501, created_date: '2026-10-24T17:10:00', closed_date: '2026-10-24T18:22:00', number_of_people: 2, dining_option: 0, subtotal: '71.99', discount_amount: '0.00', tax: '7.38', table: '/resources/Table/4/', created_by: '/enterprise/User/11/' },
    { id: 502, created_date: '2026-10-24T18:05:00', closed_date: '2026-10-24T19:35:30', number_of_people: 4, dining_option: 0, subtotal: '137.70', discount_amount: '15.30', tax: '14.11', table: '/resources/Table/7/', created_by: '/enterprise/User/12/' },
    { id: 503, created_date: '2026-10-24T18:40:00', closed_date: '2026-10-24T18:58:00', number_of_people: 1, dining_option: 1, subtotal: '33.00', discount_amount: '0', tax: '3.38', table: null, created_by: '/enterprise/User/11/' },
    { id: 504, created_date: '2026-10-24T19:15:00', closed_date: '2026-10-24T19:40:00', number_of_people: 2, dining_option: 2, dining_option_name: 'DoorDash Delivery', subtotal: '52.00', discount_amount: '0', tax: '5.33', table: null, created_by: '/enterprise/User/12/' },
    { id: 505, created_date: '2026-10-24T20:00:00', number_of_people: 2, dining_option: 0, subtotal: '42.00', discount_amount: '0', tax: '4.31', table: '/resources/Table/2/', voided: true },
  ],
  items: [
    ri(501, 'Grilled Salmon', 'Food', 2, '28.00', '56.00'), ri(501, 'Glass of Pinot', 'Wine', 1, '15.99', '15.99'),
    ri(502, 'Ribeye Steak', 'Food', 2, '42.00', '75.60', '8.40'), ri(502, 'House Burger', 'Food', 2, '19.00', '34.20', '3.80'), ri(502, 'Glass of Pinot', 'Wine', 2, '15.50', '27.90', '3.10'),
    ri(503, 'House Burger', 'Food', 1, '19.00', '19.00'), ri(503, 'Caesar Salad', 'Food', 1, '14.00', '14.00'),
    ri(504, 'Mushroom Risotto', 'Food', 1, '24.00', '24.00'), ri(504, 'Grilled Salmon', 'Food', 1, '28.00', '28.00'),
    ri(505, 'Ribeye Steak', 'Food', 1, '42.00', '42.00', '0', true),
  ],
  payments: [
    { uuid: 'RP1', order: '/resources/Order/501/', amount: '79.37', tip: '14.40', created_date: '2026-10-24T18:22:00' },
    { uuid: 'RP2a', order: '/resources/Order/502/', amount: '75.90', tip: '12.00', created_date: '2026-10-24T19:34:00' },
    { uuid: 'RP2b', order: '/resources/Order/502/', amount: '75.91', tip: '15.50', created_date: '2026-10-24T19:35:30' },
    { uuid: 'RP3', order: '/resources/Order/503/', amount: '36.38', tip: '0.00', created_date: '2026-10-24T18:58:00' },
    { uuid: 'RP3r', order: '/resources/Order/503/', amount: '-14.00', tip: '0.00', created_date: '2026-10-24T19:10:00' },
    { uuid: 'RP4', order: '/resources/Order/504/', amount: '57.33', tip: '0.00', created_date: '2026-10-24T19:40:00' },
  ],
  timesheets: [
    { employee: '/resources/Employee/11/', role_name: 'Server', clock_in: '2026-10-24T16:30:00', clock_out: '2026-10-24T22:30:00', hourly_rate: '16.50', regular_hours: 6, overtime_hours: 0 },
    { employee: '/resources/Employee/12/', role_name: 'Server', clock_in: '2026-10-24T17:00:00', clock_out: '2026-10-24T22:15:00', hourly_rate: '16.50', regular_hours: 5.25, overtime_hours: 0 },
    { employee: '/resources/Employee/13/', role_name: 'Line Cook', clock_in: '2026-10-24T15:00:00', clock_out: '2026-10-24T22:30:00', hourly_rate: '24.35', regular_hours: 7.5, overtime_hours: 0 },
  ],
};

/* -------------------------------------------------------------- SpotOn */
const si = (name, category, quantity, netAmount, grossAmount = netAmount, voided = false) => ({ name, category, quantity, netAmount, grossAmount, voided });
export const SPOTON_SAME_DAY = {
  tz: TZ, date: DATE,
  employees: PEOPLE.map((p) => ({ id: p.id, firstName: p.first, lastName: p.last })),
  checks: [
    { id: 'SO-1', openedAt: '2026-10-25T00:10:00Z', closedAt: '2026-10-25T01:22:00Z', guestCount: 2, orderType: 'Dine In', employeeId: 'TM-ana', tableName: '4', subtotal: 71.99, discountTotal: 0, taxTotal: 7.38, tipTotal: 14.4,
      items: [si('Grilled Salmon', 'Food', 2, 56), si('Glass of Pinot', 'Wine', 1, 15.99)] },
    { id: 'SO-2', openedAt: '2026-10-25T01:05:00Z', closedAt: '2026-10-25T02:35:30Z', guestCount: 4, orderType: 'Dine In', employeeId: 'TM-ben', tableName: '7', subtotal: '137.70', discountTotal: '15.30', taxTotal: '14.11', tipTotal: '27.50',
      items: [si('Ribeye Steak', 'Food', 2, 75.6, 84), si('House Burger', 'Food', 2, 34.2, 38), si('Glass of Pinot', 'Wine', 2, 27.9, 31)] },
    { id: 'SO-3', openedAt: '2026-10-25T01:40:00Z', closedAt: '2026-10-25T01:58:00Z', guestCount: 1, orderType: 'Takeout', employeeId: 'TM-ana', tableName: '', subtotal: 33, discountTotal: 0, taxTotal: 3.38, tipTotal: 0,
      items: [si('House Burger', 'Food', 1, 19), si('Caesar Salad', 'Food', 1, 14)] },
    { id: 'SO-4', openedAt: '2026-10-25T02:15:00Z', closedAt: '2026-10-25T02:40:00Z', guestCount: 2, orderType: 'DoorDash Delivery', employeeId: 'TM-ben', tableName: '', subtotal: 52, discountTotal: 0, taxTotal: 5.33, tipTotal: 0,
      items: [si('Mushroom Risotto', 'Food', 1, 24), si('Grilled Salmon', 'Food', 1, 28)] },
    { id: 'SO-5', openedAt: '2026-10-25T03:00:00Z', guestCount: 2, orderType: 'Dine In', voided: true, tableName: '2', subtotal: 42, discountTotal: 0, taxTotal: 0, tipTotal: 0,
      items: [si('Ribeye Steak', 'Food', 1, 42, 42, true)] },
  ],
  payments: [
    { id: 'SP1', checkId: 'SO-1', amount: 79.37, tipAmount: 14.4, paidAt: '2026-10-25T01:22:00Z', status: 'APPROVED' },
    { id: 'SP2a', checkId: 'SO-2', amount: 75.9, tipAmount: 12, paidAt: '2026-10-25T02:34:00Z', status: 'APPROVED' },
    { id: 'SP2b', checkId: 'SO-2', amount: 75.91, tipAmount: 15.5, paidAt: '2026-10-25T02:35:30Z', status: 'APPROVED' },
    { id: 'SP2x', checkId: 'SO-2', amount: 151.81, tipAmount: 99.99, paidAt: '2026-10-25T02:33:00Z', status: 'DECLINED' },
    { id: 'SP3', checkId: 'SO-3', amount: 36.38, tipAmount: 0, paidAt: '2026-10-25T01:58:00Z', refundAmount: 14, refundedAt: '2026-10-25T02:10:00Z', status: 'APPROVED' },
    { id: 'SP4', checkId: 'SO-4', amount: 57.33, tipAmount: 0, paidAt: '2026-10-25T02:40:00Z', status: 'APPROVED' },
  ],
  timecards: [
    { employeeId: 'TM-ana', jobName: 'Server', clockIn: '2026-10-24T23:30:00Z', clockOut: '2026-10-25T05:30:00Z', regularHours: 6, overtimeHours: 0, hourlyRate: 16.5 },
    { employeeId: 'TM-ben', jobName: 'Server', clockIn: '2026-10-25T00:00:00Z', clockOut: '2026-10-25T05:15:00Z', regularHours: 5.25, overtimeHours: 0, hourlyRate: 16.5 },
    { employeeId: 'TM-dee', jobName: 'Line Cook', clockIn: '2026-10-24T22:00:00Z', clockOut: '2026-10-25T05:30:00Z', regularHours: 7.5, overtimeHours: 0, hourlyRate: 24.35 },
  ],
};

/* ------------------------------------------------- generic CSV exports */
/** A messy order export: columns reordered and renamed, extra columns, money with $ and commas. */
export const GENERIC_ORDERS_CSV = [
  'Register,Check #,Party Size,Employee Name,Time Opened,Time Closed,Order Type,Net Sales,Sales Tax,Gratuity,Discounts,Void?,Table,Refund,Comments',
  'R1,1001,2,Ana Ruiz,10/24/2026 5:10 PM,10/24/2026 6:22 PM,Dine In,$71.99,$7.38,$14.40,$0.00,no,4,,"window, by the plant"',
  'R1,1002,4,Ben Cho,10/24/2026 6:05 PM,10/24/2026 7:35:30 PM,Dine In,$137.70,$14.11,$27.50,$15.30,no,7,,',
  'R2,1003,1,Ana Ruiz,10/24/2026 6:40 PM,10/24/2026 6:58 PM,Take Out,$33.00,$3.38,$0.00,$0.00,no,,$14.00,',
  'R2,1004,2,Ben Cho,10/24/2026 7:15 PM,10/24/2026 7:40 PM,DoorDash Delivery,$52.00,$5.33,,$0.00,no,,,',
  'R1,1005,2,,10/24/2026 8:00 PM,,Dine In,$0.00,$0.00,$0.00,$0.00,yes,2,,rang in by mistake',
].join('\n');
export const GENERIC_ITEMS_CSV = [
  'Check #,Item,Category,Qty,Net Price,Gross Price,Void?',
  '1001,Grilled Salmon,Food,2,56.00,56.00,no',
  '1001,Glass of Pinot,Wine,1,15.99,15.99,no',
  '1002,Ribeye Steak,Food,2,75.60,84.00,no',
  '1002,House Burger,Food,2,34.20,38.00,no',
  '1002,Glass of Pinot,Wine,2,27.90,31.00,no',
  '1003,House Burger,Food,1,19.00,19.00,no',
  '1003,Caesar Salad,Food,1,14.00,14.00,no',
  '1004,Mushroom Risotto,Food,1,24.00,24.00,no',
  '1004,Grilled Salmon,Food,1,28.00,28.00,no',
  '1005,Ribeye Steak,Food,1,42.00,42.00,yes',
].join('\n');
export const GENERIC_SHIFTS_CSV = [
  'Employee,Position,Clock In,Clock Out,Hourly Rate,Notes',
  'Ana Ruiz,Server,10/24/2026 4:30 PM,10/24/2026 10:30 PM,$16.50,',
  'Ben Cho,Server,10/24/2026 5:00 PM,10/24/2026 10:15 PM,$16.50,',
  'Dee Park,Line Cook,10/24/2026 3:00 PM,10/24/2026 10:30 PM,$24.35,closed the line',
].join('\n');
/** One row per day: the manual-days path, never made into orders. */
export const GENERIC_DAYS_CSV = [
  'Business Date,Covers,Net Sales,Labor Hours,Labor Cost,Weather',
  '10/23/2026,118,"$4,210.50",61.5,"$1,180.25",rain',
  '10/24/2026,142,"$5,034.75",70,"$1,342.00",',
  '10/25/2026,,(12.00),,,',
].join('\n');
