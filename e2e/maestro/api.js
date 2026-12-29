/*
 * Shared Maestro setup helper for the Android thin loops.
 *
 * Maestro flows use the committed testIDs for everything users can see. This
 * script is deliberately invisible setup: the Expo contract has no registration
 * selectors, and the counterpart's ride/accept/complete steps belong to the
 * other app, so test data is created through the real cmd/e2eserver HTTP API.
 * Run with `runScript` and an ACTION env var.
 */

var BASE = typeof API_BASE !== 'undefined' ? API_BASE : 'http://127.0.0.1:8099';
var PASSWORD = 'SecurePass1';
// Maestro injects the flow/runScript env vars as globals. Do not redeclare a
// `var` with those exact names: hoisting shadows the injected value.
var action = typeof ACTION !== 'undefined' ? ACTION : '';
var role = typeof ROLE !== 'undefined' ? ROLE : 'rider';
var lat = typeof LAT !== 'undefined' ? Number(LAT) : 40.7128;
var lng = typeof LNG !== 'undefined' ? Number(LNG) : -74.006;
var dropLat = typeof DROP_LAT !== 'undefined' ? Number(DROP_LAT) : 40.758;
var dropLng = typeof DROP_LNG !== 'undefined' ? Number(DROP_LNG) : -73.9855;

function headers(token) {
  var h = { 'Content-Type': 'application/json' };
  if (token) h.Authorization = 'Bearer ' + token;
  return h;
}

function requireOk(response, label) {
  if (!response.ok) {
    throw new Error(label + ' failed: ' + response.status + ' ' + response.body);
  }
  return response;
}

function parsed(response, label) {
  requireOk(response, label);
  return response.body ? json(response.body) : {};
}

function post(path, body, token) {
  return http.post(BASE + path, { headers: headers(token), body: JSON.stringify(body) });
}

function put(path, body, token) {
  return http.put(BASE + path, { headers: headers(token), body: JSON.stringify(body) });
}

function get(path, token) {
  return http.get(BASE + path, { headers: headers(token) });
}

function login(email) {
  return parsed(post('/api/v1/auth/login', { email: email, password: PASSWORD }), 'login');
}

function createUser(whichRole) {
  var suffix = String(Date.now()).slice(-9) + String(Math.floor(Math.random() * 1000));
  var email = whichRole + '.' + suffix + '@test.com';
  var phone = '+1' + String(Date.now()).slice(-10);
  requireOk(post('/api/v1/auth/register', {
    email: email,
    phone: phone,
    password: PASSWORD
  }), 'register ' + role);

  if (role === 'driver') {
    var first = login(email);
    var promoted = post('/api/v1/driver/register', {}, first.access_token);
    requireOk(promoted, 'driver promotion');
    // The promotion changes the DB role, not the already-issued JWT.
    login(email);
  }

  if (role === 'driver') {
    output.driverEmail = email;
    output.driverPassword = PASSWORD;
  } else {
    output.riderEmail = email;
    output.riderPassword = PASSWORD;
  }
}

function driverOnline() {
  var session = login(output.driverEmail);
  requireOk(put('/api/v1/driver/me/status', { status: 'online' }, session.access_token), 'driver online');
  requireOk(put('/api/v1/geo/driver/location', {
    lat: lat, lng: lng, heading: 0, speed: 0
  }, session.access_token), 'driver location');
  output.driverOnline = 'true';
}

function createRide() {
  var session = login(output.riderEmail);
  requireOk(put('/api/v1/geo/rider/location', { lat: lat, lng: lng }, session.access_token), 'rider location');
  var body = {
    pickup_lat: lat,
    pickup_lng: lng,
    dropoff_lat: dropLat,
    dropoff_lng: dropLng,
    pickup_address: 'E2E Pickup',
    dropoff_address: 'E2E Destination Plaza',
    vehicle_type: 'sedan'
  };
  var stops = [];
  if (typeof STOP1_LAT !== 'undefined') {
    stops.push({
      lat: Number(STOP1_LAT),
      lng: Number(STOP1_LNG),
      address: typeof STOP1_ADDR !== 'undefined' ? STOP1_ADDR : ''
    });
  }
  if (typeof STOP2_LAT !== 'undefined') {
    stops.push({
      lat: Number(STOP2_LAT),
      lng: Number(STOP2_LNG),
      address: typeof STOP2_ADDR !== 'undefined' ? STOP2_ADDR : ''
    });
  }
  if (stops.length > 0) body.stops = stops;
  var created = parsed(post('/api/v1/rides', body, session.access_token), 'create ride');
  output.rideId = created.ride.id;
}

function acceptCurrent() {
  var rider = login(output.riderEmail);
  var current = parsed(get('/api/v1/rides/current', rider.access_token), 'rider current ride');
  if (!current.ride) throw new Error('rider has no current ride to accept');
  var driver = login(output.driverEmail);
  requireOk(post('/api/v1/driver/rides/' + current.ride.id + '/accept', {}, driver.access_token), 'accept ride');
  output.rideId = current.ride.id;
}

function advanceCurrent() {
  var driver = login(output.driverEmail);
  var current = parsed(get('/api/v1/driver/rides/current', driver.access_token), 'driver current ride');
  if (!current.ride) throw new Error('driver has no current ride to advance');
  var id = current.ride.id;

  // Arrival is owned by the server location hot path, never by a UI button.
  requireOk(put('/api/v1/geo/driver/location', {
    lat: lat, lng: lng, heading: 0, speed: 0
  }, driver.access_token), 'driver arrival fix');
  var arrived = parsed(get('/api/v1/driver/rides/current', driver.access_token), 'driver arrived ride');
  if (!arrived.ride || arrived.ride.status !== 'driver_arrived') {
    throw new Error('expected driver_arrived, got ' + (arrived.ride && arrived.ride.status));
  }
  requireOk(put('/api/v1/driver/rides/' + id + '/status', { status: 'in_progress' }, driver.access_token), 'in_progress');
  requireOk(put('/api/v1/driver/rides/' + id + '/status', { status: 'completed' }, driver.access_token), 'completed');
  output.rideStatus = 'completed';
}

function receipt() {
  var rider = login(output.riderEmail);
  var result = parsed(get('/api/v1/rides/' + output.rideId + '/receipt', rider.access_token), 'receipt');
  var breakdown = result.receipt.breakdown || {};
  output.receiptTotalMinor = String(breakdown.grand_total_minor);
  output.receiptCurrency = String(breakdown.currency || result.receipt.currency || 'USD');
  output.receiptMinorUnitExponent = String(breakdown.minor_unit_exponent);
}

function assertNoCurrentRide() {
  var rider = login(output.riderEmail);
  var current = parsed(get('/api/v1/rides/current', rider.access_token), 'rider current ride');
  if (current.ride) throw new Error('ride created before confirmation submit: ' + current.ride.id);
  output.noCurrentRide = 'true';
}

if (action === 'create-user') createUser(role);
else if (action === 'driver-online') driverOnline();
else if (action === 'create-ride') createRide();
else if (action === 'accept-current') acceptCurrent();
else if (action === 'advance-current') advanceCurrent();
else if (action === 'receipt') receipt();
else if (action === 'assert-no-current-ride') assertNoCurrentRide();
else throw new Error('unknown ACTION: ' + action);
