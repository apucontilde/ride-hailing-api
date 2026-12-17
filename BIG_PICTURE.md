# open source self hostable ride-hailing-api
 - Custom authorization and authentication
    - consider use Oauth or other authent methods [ PLan for this, Spike]
 - Region holds all points and roads of a metropolitan region
 - Routing, Driver and Rider track and database sharding works within a Region 
 - Routing runs on A* algo written in Go
 - Routing CAN include altitude for areas of high alt-differences [Plan to make this optional]
 - Multi region routing to come later. [PLan for this]
 - Uses PG, consider Mysql or others (given pq routing is not performant) [Plan for this]
# open source translatable rider and driver cross platform app.
other clients should be customizable and adapta ble [ Plan for this, security?]
