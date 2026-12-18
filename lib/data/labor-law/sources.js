/**
 * Where every wage-and-hour figure in lib/data/labor-law/ comes from. Pure data.
 *
 * Each source names who published it, the page, the date the page itself gives
 * (its revision or publish date) and the date we read it. `kind` says what it is:
 *   official  a government page (labor department, city office)
 *   law-firm  a published summary by an employment law firm or payroll provider
 *   research  a research center's compiled table
 *
 * How sure we are of a figure is on the figure (`check` in states.js and
 * local.js), never here:
 *   official     read on the government page on the date shown
 *   two-sources  two or more independent published sources give the same figure
 *   one-source   only one source gives it, or the sources disagree. Shown as
 *                "reported, not yet confirmed" and never used to flag a wage
 *   summary      a long-standing rule (not a dollar figure) written from the
 *                source named; not re-read line by line in this pass
 *   calculated   arithmetic from a rule the source states (for example a tip
 *                credit fixed in dollars taken off a confirmed minimum)
 */

/** The date every table in this folder was brought up to. */
export const AS_OF = '2026-12-10';

/** @type {Record<string, { name: string, url: string, dated: string, read: string, kind: 'official' | 'law-firm' | 'research' }>} */
export const SOURCES = {
  flsa: { name: 'US Department of Labor, Fair Labor Standards Act', url: 'https://www.dol.gov/agencies/whd/flsa', dated: 'standing law', read: AS_OF, kind: 'official' },
  dolOvertime: { name: 'US Department of Labor, Overtime pay and the $684 a week salary level', url: 'https://www.dol.gov/agencies/whd/overtime', dated: 'standing law', read: AS_OF, kind: 'official' },
  dolMin: { name: 'US Department of Labor, Consolidated State Minimum Wage Table', url: 'https://www.dol.gov/agencies/whd/mw-consolidated', dated: '2026-07-01', read: AS_OF, kind: 'official' },
  dolTipped: { name: 'US Department of Labor, Minimum Wages for Tipped Employees', url: 'https://www.dol.gov/agencies/whd/state/minimum-wage/tipped', dated: '2026-11-05', read: AS_OF, kind: 'official' },
  dolMeal: { name: 'US Department of Labor, Minimum Length of Meal Period Required under State Law', url: 'https://www.dol.gov/agencies/whd/state/meal-breaks', dated: '2023-01-01', read: AS_OF, kind: 'official' },
  dolRest: { name: 'US Department of Labor, Minimum Paid Rest Period Requirements under State Law', url: 'https://www.dol.gov/agencies/whd/state/rest-periods', dated: '2023-01-01', read: AS_OF, kind: 'official' },
  polsinelli2027: { name: 'Polsinelli, Jan. 1, 2027 Minimum Wage Update: State and Local Increases', url: 'https://www.jdsupra.com/legalnews/jan-1-2027-minimum-wage-update-state-1122581/', dated: '2026-11-30', read: AS_OF, kind: 'law-firm' },
  adp2027: { name: 'ADP, 60+ Minimum Wage Increases Set for January 1, 2027', url: 'https://sbshrs.adpinfo.com/blog/60-minimum-wage-increases-set-for-january-1-2027-is-your-state-county-or-city-one-of-them', dated: '2026-11-09', read: AS_OF, kind: 'law-firm' },
  littler2026: { name: 'Littler, Semi-Annual 2026 Rates Update: Minimum Wage, Tips and Exempt Pay', url: 'https://www.littler.com/news-analysis/asap/littlers-semi-annual-2026-rates-update-minimum-wage-tips-and-exempt-pay', dated: '2026-06-10', read: AS_OF, kind: 'law-firm' },
  berkeleyLC: { name: 'UC Berkeley Labor Center, Inventory of US City and County Minimum Wage Ordinances', url: 'https://laborcenter.berkeley.edu/inventory-of-us-city-and-county-minimum-wage-ordinances', dated: '2026-12-02', read: AS_OF, kind: 'research' },
  epi2027: { name: 'Economic Policy Institute, 2027 minimum wage increases by locality', url: 'https://www.epi.org/chart/2027-new-year-mw-table-2-minimum-wage-increases-tipped-minimum-wage-increases-and-type-of-increase-by-locality/', dated: '2026-12', read: AS_OF, kind: 'research' },
  epiTracker: { name: 'Economic Policy Institute, Minimum Wage Tracker', url: 'https://www.epi.org/minimum-wage-tracker/', dated: '2026-12', read: AS_OF, kind: 'research' },
  dwtJan2026: { name: 'Davis Wright Tremaine, California statewide and local minimum wage increases effective January 1, 2026', url: 'https://www.dwt.com/blogs/employment-labor-and-benefits/2025/12/california-minimum-wage-state-and-local-increases', dated: '2025-12-15', read: AS_OF, kind: 'law-firm' },
  dwtJul2026: { name: 'Davis Wright Tremaine, California local wage increases effective July 1, 2026', url: 'https://www.dwt.com/blogs/employment-labor-and-benefits/2026/06/california-local-minimum-wage-increases-july-2026', dated: '2026-06-12', read: AS_OF, kind: 'law-firm' },
  caDir2027: { name: 'California Department of Industrial Relations, release 2026-66 (2027 minimum wage)', url: 'https://dir.ca.gov/DIRNews/2026/2026-66.html', dated: '2026-08-13', read: AS_OF, kind: 'official' },
  caOvertime: { name: 'California Labor Commissioner, Overtime FAQ', url: 'https://www.dir.ca.gov/dlse/faq_overtime.htm', dated: 'standing law', read: AS_OF, kind: 'official' },
  oaklandMW: { name: 'City of Oakland, Minimum Wage, Sick Leave and Other Labor Laws', url: 'https://www.oaklandca.gov/Government/Departments/Workplace-Employment-Standards/Oakland-Minimum-Wage-Sick-Leave-and-Other-Labor-Laws', dated: '2026', read: AS_OF, kind: 'official' },
  waLocal: { name: 'Washington Labor & Industries, Local minimum wage rates', url: 'https://lni.wa.gov/workers-rights/wages/minimum-wage/local-minimum-wage-rates', dated: '2026', read: AS_OF, kind: 'official' },
  millerNash2027: { name: 'Miller Nash, Washington State Minimum Wage Updates for 2027', url: 'https://www.millernash.com/industry-news/washington-state-minimum-wage-updates-for-2027-including-local-governments-exceeding-the-states-minimum-wage', dated: '2026-10-27', read: AS_OF, kind: 'law-firm' },
  nyTipped: { name: 'New York State Department of Labor, Minimum Wage for Tipped Workers', url: 'https://dol.ny.gov/minimum-wage-tipped-workers', dated: '2026', read: AS_OF, kind: 'official' },
  nyHospitality: { name: 'New York State Department of Labor, Hospitality Industry Wage Order (Part 146)', url: 'https://forms.labor.ny.gov/WP/CR146.pdf', dated: 'standing rule', read: AS_OF, kind: 'official' },
  mnDli2026: { name: 'Minnesota Department of Labor and Industry, new minimum wage and meal and rest break laws, January 1, 2026', url: 'https://content.govdelivery.com/accounts/MNDLI/bulletins/3fd01d9', dated: '2025-12', read: AS_OF, kind: 'official' },
  montgomeryMD: { name: 'Montgomery County, Maryland, Minimum Wage', url: 'https://montgomerycountymd.gov/minimumwage', dated: '2026-07-01', read: AS_OF, kind: 'official' },
  boulderCity: { name: 'City of Boulder, Local Minimum Wage', url: 'https://bouldercolorado.gov/local-minimum-wage', dated: '2026', read: AS_OF, kind: 'official' },
  boulderCounty: { name: 'Boulder County, Local Minimum Wage', url: 'https://bouldercounty.gov/departments/commissioners/local-minimum-wage', dated: '2026', read: AS_OF, kind: 'official' },
  edgewater: { name: 'City of Edgewater, Minimum Wage', url: 'https://www.edgewaterco.gov/doing-business/minimum-wage', dated: '2026', read: AS_OF, kind: 'official' },
  denver: { name: 'Denver Labor, Minimum Wage', url: 'https://denvergov.org/Government/Agencies-Departments-Offices/Agencies-Departments-Offices-Directory/Auditors-Office/Denver-Labor/Citywide-Minimum-Wage/Minimum-Wage', dated: '2026', read: AS_OF, kind: 'official' },
  stPaul2027: { name: 'City of Saint Paul, Minimum Wage Rates for 2027', url: 'https://stpaul.gov/news/announcing-city-saint-paul-minimum-wage-rates-2027', dated: '2026', read: AS_OF, kind: 'official' },
  reportingLittler: { name: 'Littler, A Temperature Check on States’ Reporting Time Pay Requirements', url: 'https://www.littler.com/news-analysis/asap/temperature-check-states-reporting-time-pay-requirements-era-covid-19', dated: '2020-06-30', read: AS_OF, kind: 'law-firm' },
  berkeleyFWW: { name: 'City of Berkeley, Fair Workweek FAQ', url: 'https://berkeleyca.gov/sites/default/files/documents/Fair%20Workweek%20FAQ_Rev.08.23.24.pdf', dated: '2024-08-23', read: AS_OF, kind: 'official' },
  emeryvilleFWW: { name: 'City of Emeryville, Fair Workweek FAQ', url: 'https://www.emeryville.org/files/assets/city/v/1/development/documents/fair-workweek-ordinance/fww-faq_updated.july2024.pdf', dated: '2024-07', read: AS_OF, kind: 'official' },
  sfFRERO: { name: 'City of San Francisco, Formula Retail Employee Rights Ordinance', url: 'https://www.sf.gov/information--formula-retail-employee-rights-ordinance', dated: '2025', read: AS_OF, kind: 'official' },
  oregonFWW: { name: 'Oregon Bureau of Labor and Industries, Predictive Scheduling', url: 'https://www.oregon.gov/boli/workers/pages/predictive-scheduling.aspx', dated: '2026', read: AS_OF, kind: 'official' },
  seattleFWW: { name: 'Seattle Office of Labor Standards, Secure Scheduling', url: 'https://seattle.gov/laborstandards/ordinances/secure-scheduling', dated: '2026', read: AS_OF, kind: 'official' },
  chicagoFWW: { name: 'Illinois Legal Aid Online, Chicago work schedule rights (Fair Workweek)', url: 'https://www.illinoislegalaid.org/legal-information/what-are-my-rights-my-work-schedule-chicago', dated: '2026', read: AS_OF, kind: 'law-firm' },
  chicagoFWW2026: { name: 'Littler, Chicago changes to Fair Workweek rules effective June 1, 2026', url: 'https://www.littler.com/news-analysis/asap/chicago-implements-changes-fair-workweek-rules-which-take-effect-june-1-2026', dated: '2026', read: AS_OF, kind: 'law-firm' },
  phillyFWW: { name: 'City of Philadelphia, Fair Workweek FAQ', url: 'https://www.phila.gov/media/20231218102835/FWW-FAQ-December-2023.pdf', dated: '2023-12', read: AS_OF, kind: 'official' },
  nycFWW: { name: 'NYC Department of Consumer and Worker Protection, Fair Workweek for fast food FAQ', url: 'https://nyc.gov/assets/dca/downloads/pdf/workers/FAQs-FairWorkweek-FastFood.pdf', dated: '2026', read: AS_OF, kind: 'official' },
  okSQ832: { name: 'KGOU, Ballot provision to raise Oklahoma’s minimum wage fails (State Question 832)', url: 'https://www.kgou.org/politics-and-government/2026-06-16/ballot-provision-to-raise-oklahomas-minimum-wage-fails', dated: '2026-06-16', read: AS_OF, kind: 'law-firm' },
};

/** The sources behind a list of ids, for showing. Unknown ids are dropped. */
export const sourcesOf = (ids = []) => ids.map((id) => (SOURCES[id] ? { id, ...SOURCES[id] } : null)).filter(Boolean);
