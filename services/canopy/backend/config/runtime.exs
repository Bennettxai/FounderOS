import Config

# runtime.exs is evaluated at runtime (not at compile time) for all environments,
# including releases. Load secrets from environment variables here.

if System.get_env("PHX_SERVER") do
  config :canopy, CanopyWeb.Endpoint, server: true
end

config :canopy, CanopyWeb.Endpoint,
  http: [port: String.to_integer(System.get_env("PORT", "9190"))]

# FounderOS patch (b), W13-23: the shared secret every request and socket
# must carry (CanopyWeb.Plugs.RequireSharedSecret). Unset means every request
# is refused, not that the check is off.
config :canopy, :shared_secret, System.get_env("CANOPY_SHARED_SECRET")

if config_env() in [:dev, :prod] do
  # CORS origins, overridable via env. Comma-separated.
  cors_origins =
    "CANOPY_CORS_ORIGINS"
    |> System.get_env("")
    |> String.split(",", trim: true)

  if cors_origins != [] do
    config :canopy, :cors_origins, cors_origins
  end
end

if config_env() == :prod do
  # ---------------------------------------------------------------------------
  # Required environment variables — application will not start without these.
  # No defaults. Crash loudly at boot, not silently at runtime.
  # ---------------------------------------------------------------------------

  database_url =
    System.get_env("DATABASE_URL") ||
      raise """
      Environment variable DATABASE_URL is required in production.
      Example: ecto://USER:PASS@HOST/DATABASE
      """

  secret_key_base =
    System.get_env("SECRET_KEY_BASE") ||
      raise """
      Environment variable SECRET_KEY_BASE is required in production.
      Generate one with: mix phx.gen.secret
      """

  # FounderOS patch (d), W13-26: MIOSA is optional, as in dev. FounderOS
  # runs Canopy with MIOSA_API_URL and MIOSA_API_KEY unset, so Canopy can't
  # make billable sandboxes outside FounderOS's spend gate; sandbox
  # provisioning is then skipped (Canopy.Miosa.configured?/0 is false).
  miosa_api_url = System.get_env("MIOSA_API_URL", "")
  miosa_api_key = System.get_env("MIOSA_API_KEY", "")

  maybe_ipv6 = if System.get_env("ECTO_IPV6") in ~w(true 1), do: [:inet6], else: []
  host = System.get_env("PHX_HOST") || "canopy.app"

  config :canopy, Canopy.Repo,
    url: database_url,
    pool_size: String.to_integer(System.get_env("POOL_SIZE") || "10"),
    socket_options: maybe_ipv6

  config :canopy, :dns_cluster_query, System.get_env("DNS_CLUSTER_QUERY")

  config :canopy, :miosa_api_url, miosa_api_url
  config :canopy, :miosa_api_key, miosa_api_key

  bind_ip =
    case System.get_env("PHX_BIND_IP") do
      nil ->
        # Default: localhost only. Network exposure requires explicit opt-in via PHX_BIND_IP.
        {127, 0, 0, 1}

      "0.0.0.0" ->
        {0, 0, 0, 0}

      "::" ->
        {0, 0, 0, 0, 0, 0, 0, 0}

      ip_string ->
        case :inet.parse_address(String.to_charlist(ip_string)) do
          {:ok, ip} -> ip
          {:error, _} -> raise "PHX_BIND_IP=#{ip_string} is not a valid IP address"
        end
    end

  # FounderOS patch (c), W13-24: in a release the socket accepts the same
  # FounderOS origins as dev (CANOPY_ALLOWED_ORIGINS), not PHX_HOST, because
  # the page that opens it is FounderOS's /canopy/ on the local API origin.
  # Unset keeps upstream's behaviour (PHX_HOST).
  check_origin =
    case System.get_env("CANOPY_ALLOWED_ORIGINS") do
      nil -> true
      list -> list |> String.split(",", trim: true) |> Enum.map(&String.trim/1)
    end

  config :canopy, CanopyWeb.Endpoint,
    url: [host: host, port: 443, scheme: "https"],
    http: [ip: bind_ip],
    check_origin: check_origin,
    secret_key_base: secret_key_base
end
