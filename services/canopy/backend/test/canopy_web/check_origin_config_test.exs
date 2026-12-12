defmodule CanopyWeb.CheckOriginConfigTest do
  # FounderOS patch (c), W13-24: the socket checks Origin in dev too.
  # async: false because it changes OS env while reading the config files.
  use ExUnit.Case, async: false

  @dev Path.expand("../../config/dev.exs", __DIR__)
  @runtime Path.expand("../../config/runtime.exs", __DIR__)

  defp endpoint(config), do: get_in(config, [:canopy, CanopyWeb.Endpoint])

  defp with_env(vars, fun) do
    prev = Map.new(vars, fn {k, _} -> {k, System.get_env(k)} end)

    Enum.each(vars, fn
      {k, nil} -> System.delete_env(k)
      {k, v} -> System.put_env(k, v)
    end)

    try do
      fun.()
    after
      Enum.each(prev, fn
        {k, nil} -> System.delete_env(k)
        {k, v} -> System.put_env(k, v)
      end)
    end
  end

  test "dev checks origins against the FounderOS API by default" do
    with_env([{"CANOPY_ALLOWED_ORIGINS", nil}], fn ->
      ep = endpoint(Config.Reader.read!(@dev, env: :dev))
      assert ep[:check_origin] == ["http://127.0.0.1:8801", "http://localhost:8801"]
      refute ep[:check_origin] == false
    end)
  end

  test "dev takes CANOPY_ALLOWED_ORIGINS" do
    with_env([{"CANOPY_ALLOWED_ORIGINS", "http://127.0.0.1:8860, http://127.0.0.1:5273"}], fn ->
      ep = endpoint(Config.Reader.read!(@dev, env: :dev))
      assert ep[:check_origin] == ["http://127.0.0.1:8860", "http://127.0.0.1:5273"]
    end)
  end

  test "dev binds loopback only" do
    ep = endpoint(Config.Reader.read!(@dev, env: :dev))
    assert ep[:http][:ip] == {127, 0, 0, 1}
  end

  test "a release checks origins too, and binds loopback without PHX_BIND_IP" do
    with_env(
      [
        {"DATABASE_URL", "ecto://u:p@127.0.0.1/db"},
        {"SECRET_KEY_BASE", String.duplicate("a", 64)},
        {"CANOPY_ALLOWED_ORIGINS", "http://127.0.0.1:8801"},
        {"PHX_BIND_IP", nil},
        {"MIOSA_API_URL", nil},
        {"MIOSA_API_KEY", nil}
      ],
      fn ->
        config = Config.Reader.read!(@runtime, env: :prod, target: :host)
        ep = endpoint(config)
        assert ep[:check_origin] == ["http://127.0.0.1:8801"]
        assert ep[:http][:ip] == {127, 0, 0, 1}
        # FounderOS patch (d): MIOSA stays off without the variables.
        assert get_in(config, [:canopy, :miosa_api_url]) == ""
        assert get_in(config, [:canopy, :miosa_api_key]) == ""
      end
    )
  end
end
