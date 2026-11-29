> Historical manual-review notes from the retired Flutter POC (2026-11-28). Kept only as a
> reminder of behaviors to re-check; authoritative current state lives in `rider_app_plans/STATUS.md`,
> `driver_app_plans/STATUS.md` and `design/specs/e2e-contract.md`.

do not dismiss offer by clicking away, only by clicking reject/pass

on login rider and driver app restore inprogress trip

login does not persits between reloads on both apps web

instead of driver clicks button "Arrived at pickup", the driver position update is checked for distance to pickup, and the rider is notified when the driver is nerby and when the driver arrrives. State of trip on both apps is advanced automatically.

Change destination is pushed to driver via WS.

Change destination displays new estimate with confirmation windows for rider before actually cahnging the destination after the rider picks new destination.

driver app, enter to login not working on web

driver app new ride popup shows destination, distance and time estimmates.

Rider app status is "Matching"after driver clicks Arrived at pickp. It should say waiting for driver or something like that.

rider app gets something to mark the stops bbefore destination

driver app map shows only next stop, all stops can be seen in the bottom drawer

rider and driver: zoom map to fit route (all stops) not working on android or windows desktop

on cancel ride request, previous inputs and stops are refilled,

driver accept offer, "offer expired" is shown before trip starts.

both driver an rider should have a current location button on bottom right, that zooms to fit route, then to the current location on subsequent clicks


arrived at location deosnt work if driver alteady at location

if trip is cancelled, rider should get a screen with details

future plan(defered) cancellation reasion question after or before cancellation for both rider and driver

driver accepted cancelled trip, after multiple quick request canell reuest from rider

found” ride stays pending forever and the rider never receives the terminal update. The API plan makes a DB-backed test a required gate.

Any authenticated driver can currently accept any pending ride by UUID, and any authenticated user can cancel any ride by UUID; the canonical funnel/ownership work closes both.

rider app on web and desktop, bottom drowe doesnot grow on drag tab