// Command ridetool is a dev companion CLI that moves a live ride forward
// through the real public API. It never calls a dev/force endpoint and never
// fabricates a transition: every step is performed against the API and then
// confirmed by re-reading the ride.
//
// Usage:
//
//	go run ./cmd/ridetool step --email driver1@test.com --password "$RIDETOOL_PASSWORD" --to completed
//
// See cmd/ridetool/README.md for the full command reference.
package main

import (
	"context"
	"errors"
	"flag"
	"fmt"
	"io"
	"net/http"
	"os"
	"os/signal"
	"strings"
	"time"
)

const (
	defaultAPI   = "http://localhost:8080"
	defaultAtLat = 9.9281
	defaultAtLng = -84.0907
)

func main() {
	os.Exit(runMain())
}

func runMain() int {
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt)
	defer stop()
	if err := run(ctx, os.Args[1:], os.Stdout, os.Stderr, os.Getenv); err != nil {
		if errors.Is(err, flag.ErrHelp) {
			return 0
		}
		writeFormat(os.Stderr, "ridetool: %v\n", err)
		return 1
	}
	return 0
}

// run is the testable entrypoint: it never calls os.Exit and writes only to
// the supplied writers.
func run(ctx context.Context, args []string, out, errOut io.Writer, getenv func(string) string) error {
	if ctx == nil {
		ctx = context.Background()
	}
	r := &runner{
		ctx:    ctx,
		out:    out,
		errOut: errOut,
		getenv: getenv,
	}
	return r.run(args)
}

type runner struct {
	ctx          context.Context
	out          io.Writer
	errOut       io.Writer
	getenv       func(string) string
	httpClient   *http.Client
	pingInterval time.Duration
	pollInterval time.Duration
}

func (r *runner) env(key string) string {
	if r.getenv == nil {
		return ""
	}
	return r.getenv(key)
}

func (r *runner) defaultAPI() string {
	if v := strings.TrimSpace(r.env("RIDETOOL_API")); v != "" {
		return v
	}
	return defaultAPI
}

func (r *runner) run(args []string) error {
	command, rest, err := parseCommand(args)
	if err != nil {
		return err
	}
	switch command {
	case "help":
		r.usage()
		return nil
	case "status":
		return r.cmdStatus(rest)
	case "step":
		return r.cmdStep(rest)
	case "drive":
		return r.cmdDrive(rest)
	case "driver online":
		return r.cmdDriverOnline(rest)
	case "ride request":
		return r.cmdRideRequest(rest)
	case "cancel":
		return r.cmdCancel(rest)
	default:
		return fmt.Errorf("unknown command %q (run: ridetool --help)", args[0])
	}
}

func (r *runner) usage() {
	writeText(r.out, `ridetool — advance a live ride through the real public API (no dev force endpoint)

Common flags (every command):
  --api <url>         API base URL (default http://localhost:8080, env RIDETOOL_API)
  --email <email>     account email (env RIDETOOL_EMAIL)
  --password <pass>   account password (env RIDETOOL_PASSWORD)
  --token <jwt>       existing access token, skips login (env RIDETOOL_TOKEN)
  Role aliases: --driver-email/--driver-password/--driver, --rider-email/--rider-password/--rider

Commands:
  status [--ride <id>] [--role rider|driver]
      Print the current (or given) ride status for the account.

  step [--ride <id>] [--to <status>] [--timeout <duration>] [driver credentials]
      Advance a driver ride one real edge by default, or up to --to
      (accepted, driver_arrived, in_progress, completed).
      accepted -> driver_arrived happens ONLY by pushing location fixes at the
      ride pickup and waiting for the server geofence (default timeout 30s).

  drive [--ride <id>] [--delay <duration>] [--timeout <duration>] [driver credentials]
      Advance the driver ride all the way to completed (step --to completed).

  driver online [--at lat,lng] [--hold|--no-hold|--once] [driver credentials]
      Set the driver online, push a location fix, and hold the driver WebSocket
      open by default (ping every 10s) until Ctrl+C. Use --no-hold/--once to exit.

  ride request --from lat,lng --to lat,lng [--pickup-address <addr>]
               [--dropoff-address <addr>] [--vehicle-type sedan] [rider credentials]
      Push rider location at pickup and create a ride.

  cancel --as rider|driver [--ride <id>] [role credential flags]
      Cancel the current (or given) ride through the real cancel endpoint.
`)
}

func (r *runner) newFlagSet(name string) *flag.FlagSet {
	fs := flag.NewFlagSet(name, flag.ContinueOnError)
	fs.SetOutput(io.Discard)
	fs.Usage = func() {}
	return fs
}

func (r *runner) parseFlags(fs *flag.FlagSet, args []string) error {
	if err := fs.Parse(args); err != nil {
		if errors.Is(err, flag.ErrHelp) {
			return flag.ErrHelp
		}
		return fmt.Errorf("%s: %w", fs.Name(), err)
	}
	if fs.NArg() > 0 {
		return fmt.Errorf("%s: unexpected argument %q", fs.Name(), fs.Arg(0))
	}
	return nil
}

type credFlags struct {
	email    string
	password string
	token    string
}

// registerCredFlags adds the common credential flags plus the role aliases.
// role is "driver", "rider", or "both".
func (r *runner) registerCredFlags(fs *flag.FlagSet, role string) *credFlags {
	c := &credFlags{}
	fs.StringVar(&c.email, "email", "", "account email (or RIDETOOL_EMAIL)")
	fs.StringVar(&c.password, "password", "", "account password (or RIDETOOL_PASSWORD)")
	fs.StringVar(&c.token, "token", "", "existing access token (or RIDETOOL_TOKEN)")
	if role == "driver" || role == "both" {
		fs.StringVar(&c.email, "driver-email", "", "alias for --email (driver)")
		fs.StringVar(&c.password, "driver-password", "", "alias for --password (driver)")
		fs.StringVar(&c.email, "driver", "", "alias for --email (driver)")
	}
	if role == "rider" || role == "both" {
		fs.StringVar(&c.email, "rider-email", "", "alias for --email (rider)")
		fs.StringVar(&c.password, "rider-password", "", "alias for --password (rider)")
		fs.StringVar(&c.email, "rider", "", "alias for --email (rider)")
	}
	return c
}

func (r *runner) resolveCreds(c *credFlags, role string) (email, password, token string) {
	email = strings.TrimSpace(c.email)
	password = c.password
	token = strings.TrimSpace(c.token)
	if role != "" && role != "both" {
		upper := strings.ToUpper(role)
		if email == "" {
			email = strings.TrimSpace(r.env("RIDETOOL_" + upper + "_EMAIL"))
		}
		if password == "" {
			password = r.env("RIDETOOL_" + upper + "_PASSWORD")
		}
	}
	if email == "" {
		email = strings.TrimSpace(r.env("RIDETOOL_EMAIL"))
	}
	if password == "" {
		password = r.env("RIDETOOL_PASSWORD")
	}
	if token == "" {
		token = strings.TrimSpace(r.env("RIDETOOL_TOKEN"))
	}
	return email, password, token
}

type session struct {
	client *Client
	role   string
	email  string
}

// openSession logs in with email/password or uses an existing token. roleHint
// is the command's required role, or "" for status (where the login/token role
// is used). If inferRoleWhenHintEmpty is true and only a token was supplied,
// the role is discovered by probing the role-gated profile endpoints.
func (r *runner) openSession(apiFlag string, creds *credFlags, roleHint string, inferRoleWhenHintEmpty bool) (*session, error) {
	api := strings.TrimSpace(apiFlag)
	if api == "" {
		api = r.defaultAPI()
	}
	client, err := NewClient(api, r.httpClient)
	if err != nil {
		return nil, err
	}
	email, password, token := r.resolveCreds(creds, roleHint)
	if token != "" {
		client.Token = token
		role := roleHint
		if role == "" {
			if !inferRoleWhenHintEmpty {
				return nil, errors.New("role is required")
			}
			role, err = client.InferRole(r.ctx)
			if err != nil {
				return nil, err
			}
		}
		return &session{client: client, role: role, email: email}, nil
	}

	login, err := client.Login(r.ctx, email, password)
	if err != nil {
		return nil, err
	}
	role := strings.TrimSpace(login.User.Role)
	if roleHint != "" && role != roleHint {
		return nil, fmt.Errorf("account %s has role %q, but this command requires %q", email, role, roleHint)
	}
	if role == "" {
		return nil, fmt.Errorf("login as %s: response did not include a user role", email)
	}
	return &session{client: client, role: role, email: email}, nil
}

func (r *runner) cmdStatus(args []string) error {
	fs := r.newFlagSet("status")
	api := fs.String("api", r.defaultAPI(), "API base URL (or RIDETOOL_API)")
	rideID := fs.String("ride", "", "ride id to inspect (default: current ride)")
	roleFlag := fs.String("role", "", "rider or driver (default: inferred from login/token)")
	creds := r.registerCredFlags(fs, "both")
	if err := r.parseFlags(fs, args); err != nil {
		if errors.Is(err, flag.ErrHelp) {
			r.usage()
			return nil
		}
		return err
	}
	roleReq := strings.ToLower(strings.TrimSpace(*roleFlag))
	if roleReq != "" && roleReq != "rider" && roleReq != "driver" {
		return fmt.Errorf("invalid --role %q: must be rider or driver", *roleFlag)
	}
	sess, err := r.openSession(*api, creds, roleReq, true)
	if err != nil {
		return err
	}
	role := sess.role
	if role != "rider" && role != "driver" {
		return fmt.Errorf("account role %q is not rider or driver", role)
	}
	id := strings.TrimSpace(*rideID)
	if id != "" {
		ride, getErr := sess.client.GetRide(r.ctx, role, id)
		if getErr != nil {
			return fmt.Errorf("get ride %s: %w", id, getErr)
		}
		writeLine(r.out, FormatRideStatus(role, ride))
		return nil
	}
	ride, err := sess.client.CurrentRide(r.ctx, role)
	if err != nil {
		return fmt.Errorf("get current ride: %w", err)
	}
	writeLine(r.out, FormatRideStatus(role, ride))
	return nil
}

func (r *runner) cmdStep(args []string) error {
	fs := r.newFlagSet("step")
	api := fs.String("api", r.defaultAPI(), "API base URL (or RIDETOOL_API)")
	rideID := fs.String("ride", "", "ride id (default: driver current ride)")
	to := fs.String("to", "", "advance up to: accepted, driver_arrived, in_progress, completed")
	timeout := fs.Duration("timeout", defaultStepTimeout, "max wait for geofence arrival")
	creds := r.registerCredFlags(fs, "driver")
	if err := r.parseFlags(fs, args); err != nil {
		if errors.Is(err, flag.ErrHelp) {
			r.usage()
			return nil
		}
		return err
	}
	if *timeout <= 0 {
		return errors.New("--timeout must be greater than zero")
	}
	toVal := strings.TrimSpace(*to)
	if toVal != "" {
		if _, err := ParseStepTarget(toVal); err != nil {
			return err
		}
	}
	sess, err := r.openSession(*api, creds, "driver", false)
	if err != nil {
		return err
	}
	stepper := &Stepper{
		Client:       sess.client,
		Out:          r.out,
		Timeout:      *timeout,
		PollInterval: r.pollInterval,
	}
	return stepper.Step(r.ctx, StepOptions{RideID: strings.TrimSpace(*rideID), To: toVal})
}

func (r *runner) cmdDrive(args []string) error {
	fs := r.newFlagSet("drive")
	api := fs.String("api", r.defaultAPI(), "API base URL (or RIDETOOL_API)")
	rideID := fs.String("ride", "", "ride id (default: driver current ride)")
	delay := fs.Duration("delay", 0, "pause between transitions")
	timeout := fs.Duration("timeout", defaultStepTimeout, "max wait for geofence arrival")
	creds := r.registerCredFlags(fs, "driver")
	if err := r.parseFlags(fs, args); err != nil {
		if errors.Is(err, flag.ErrHelp) {
			r.usage()
			return nil
		}
		return err
	}
	if *timeout <= 0 {
		return errors.New("--timeout must be greater than zero")
	}
	if *delay < 0 {
		return errors.New("--delay must not be negative")
	}
	sess, err := r.openSession(*api, creds, "driver", false)
	if err != nil {
		return err
	}
	stepper := &Stepper{
		Client:       sess.client,
		Out:          r.out,
		Timeout:      *timeout,
		PollInterval: r.pollInterval,
		Delay:        *delay,
	}
	return stepper.Step(r.ctx, StepOptions{RideID: strings.TrimSpace(*rideID), To: StatusCompleted})
}

func (r *runner) cmdDriverOnline(args []string) error {
	fs := r.newFlagSet("driver online")
	api := fs.String("api", r.defaultAPI(), "API base URL (or RIDETOOL_API)")
	at := fs.String("at", FormatLatLng(defaultAtLat, defaultAtLng), "driver position as lat,lng")
	hold := fs.Bool("hold", true, "hold the driver WebSocket open until Ctrl+C")
	noHold := fs.Bool("no-hold", false, "disable --hold and exit after pushing location")
	once := fs.Bool("once", false, "exit after going online and pushing location (no socket hold)")
	creds := r.registerCredFlags(fs, "driver")
	if err := r.parseFlags(fs, args); err != nil {
		if errors.Is(err, flag.ErrHelp) {
			r.usage()
			return nil
		}
		return err
	}
	lat, lng, err := ParseLatLng(*at)
	if err != nil {
		return err
	}
	sess, err := r.openSession(*api, creds, "driver", false)
	if err != nil {
		return err
	}
	if err := sess.client.UpdateDriverStatus(r.ctx, "online"); err != nil {
		return fmt.Errorf("set driver online: %w", err)
	}
	if err := sess.client.PushDriverLocation(r.ctx, lat, lng); err != nil {
		return fmt.Errorf("push driver location: %w", err)
	}
	writeFormat(r.out, "driver online: status=online location=%s\n", FormatLatLng(lat, lng))
	if !*hold || *noHold || *once {
		return nil
	}
	return HoldDriverSocketWithRefresh(
		r.ctx,
		sess.client.BaseURL,
		sess.client.Token,
		r.pingInterval,
		r.out,
		func(ctx context.Context) error {
			return sess.client.PushDriverLocation(ctx, lat, lng)
		},
	)
}

func (r *runner) cmdRideRequest(args []string) error {
	fs := r.newFlagSet("ride request")
	api := fs.String("api", r.defaultAPI(), "API base URL (or RIDETOOL_API)")
	from := fs.String("from", "", "pickup coordinates lat,lng (required)")
	to := fs.String("to", "", "dropoff coordinates lat,lng (required)")
	pickupAddress := fs.String("pickup-address", "", "pickup address (default Ridertool Pickup)")
	dropoffAddress := fs.String("dropoff-address", "", "dropoff address (default Ridertool Destination)")
	vehicleType := fs.String("vehicle-type", "sedan", "vehicle type")
	creds := r.registerCredFlags(fs, "rider")
	if err := r.parseFlags(fs, args); err != nil {
		if errors.Is(err, flag.ErrHelp) {
			r.usage()
			return nil
		}
		return err
	}
	if strings.TrimSpace(*from) == "" {
		return errors.New("--from lat,lng is required")
	}
	if strings.TrimSpace(*to) == "" {
		return errors.New("--to lat,lng is required")
	}
	pickupLat, pickupLng, err := ParseLatLng(*from)
	if err != nil {
		return fmt.Errorf("--from: %w", err)
	}
	dropoffLat, dropoffLng, err := ParseLatLng(*to)
	if err != nil {
		return fmt.Errorf("--to: %w", err)
	}
	pickupAddr := strings.TrimSpace(*pickupAddress)
	if pickupAddr == "" {
		pickupAddr = "Ridertool Pickup"
	}
	dropoffAddr := strings.TrimSpace(*dropoffAddress)
	if dropoffAddr == "" {
		dropoffAddr = "Ridertool Destination"
	}
	vehicle := strings.TrimSpace(*vehicleType)
	if vehicle == "" {
		vehicle = "sedan"
	}
	sess, err := r.openSession(*api, creds, "rider", false)
	if err != nil {
		return err
	}
	if pushErr := sess.client.PushRiderLocation(r.ctx, pickupLat, pickupLng); pushErr != nil {
		return fmt.Errorf("push rider location: %w", pushErr)
	}
	ride, err := sess.client.CreateRide(r.ctx, CreateRideRequest{
		PickupLat:      pickupLat,
		PickupLng:      pickupLng,
		DropoffLat:     dropoffLat,
		DropoffLng:     dropoffLng,
		PickupAddress:  pickupAddr,
		DropoffAddress: dropoffAddr,
		VehicleType:    vehicle,
	})
	if err != nil {
		return fmt.Errorf("create ride: %w", err)
	}
	writeLine(r.out, FormatRideStatus("rider", ride))
	return nil
}

func (r *runner) cmdCancel(args []string) error {
	fs := r.newFlagSet("cancel")
	api := fs.String("api", r.defaultAPI(), "API base URL (or RIDETOOL_API)")
	as := fs.String("as", "", "role to cancel as: rider or driver (required)")
	rideID := fs.String("ride", "", "ride id (default: current ride for --as)")
	creds := r.registerCredFlags(fs, "both")
	if err := r.parseFlags(fs, args); err != nil {
		if errors.Is(err, flag.ErrHelp) {
			r.usage()
			return nil
		}
		return err
	}
	role := strings.ToLower(strings.TrimSpace(*as))
	if role == "" {
		return errors.New("--as rider|driver is required")
	}
	if role != "rider" && role != "driver" {
		return fmt.Errorf("invalid --as %q: must be rider or driver", *as)
	}
	sess, err := r.openSession(*api, creds, role, false)
	if err != nil {
		return err
	}
	id := strings.TrimSpace(*rideID)
	var ride *Ride
	if id != "" {
		ride, err = sess.client.GetRide(r.ctx, role, id)
		if err != nil {
			return fmt.Errorf("load ride %s: %w", id, err)
		}
	} else {
		ride, err = sess.client.CurrentRide(r.ctx, role)
		if err != nil {
			return fmt.Errorf("load current ride: %w", err)
		}
		if ride == nil {
			return fmt.Errorf("no current ride to cancel (%s)", role)
		}
	}
	from := ride.Status
	if from == StatusCancelled {
		writeFormat(r.out, "ride %s is already cancelled; nothing to cancel\n", ride.ID)
		return nil
	}
	updated, err := sess.client.CancelRide(r.ctx, role, ride.ID)
	if err != nil {
		return fmt.Errorf("cancel ride %s: %w", ride.ID, err)
	}
	if updated.Status != StatusCancelled {
		return fmt.Errorf("cancel ride %s: server reports status %s, expected cancelled", ride.ID, updated.Status)
	}
	writeLine(r.out, FormatTransition(from, updated.Status, role))
	return nil
}
