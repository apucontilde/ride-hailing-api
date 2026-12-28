package main

import (
	"strings"
)

const openAPIVersion = "3.1.0"

// toOpenAPI31 converts the Swagger 2.0 document emitted by swag into a native
// OpenAPI 3.1 document. It is idempotent: a document already carrying
// openapi: 3.1.x is returned unchanged. The conversion keeps the existing
// contract extensions (x-error-registry / x-idempotency-registry /
// x-cursor-pagination) and custom x-* metadata intact.
func toOpenAPI31(spec map[string]any) map[string]any {
	if version, _ := spec["openapi"].(string); strings.HasPrefix(version, "3.1") {
		return spec
	}

	out := make(map[string]any, len(spec)+2)
	for key, value := range spec {
		switch key {
		case "swagger", "host", "basePath", "schemes", "consumes", "produces", "definitions", "securityDefinitions":
			continue
		default:
			out[key] = value
		}
	}
	out["openapi"] = openAPIVersion

	// servers: preserve the Swagger host/basePath/schemes as one server URL.
	host, _ := spec["host"].(string)
	basePath, _ := spec["basePath"].(string)
	schemes := stringSlice(spec["schemes"])
	if len(schemes) == 0 {
		schemes = []string{"http"}
	}
	if host != "" {
		url := schemes[0] + "://" + host + basePath
		out["servers"] = []any{map[string]any{"url": url}}
	} else if basePath != "" {
		out["servers"] = []any{map[string]any{"url": basePath}}
	}

	components := map[string]any{}
	if definitions, ok := spec["definitions"].(map[string]any); ok {
		schemas := make(map[string]any, len(definitions))
		for name, raw := range definitions {
			schemas[name] = convertSchema(raw)
		}
		components["schemas"] = schemas
	}
	if securityDefinitions, ok := spec["securityDefinitions"].(map[string]any); ok {
		schemesMap := make(map[string]any, len(securityDefinitions))
		for name, raw := range securityDefinitions {
			if scheme, ok := raw.(map[string]any); ok {
				schemesMap[name] = convertSecurityScheme(scheme)
			}
		}
		components["securitySchemes"] = schemesMap
	}
	if len(components) > 0 {
		out["components"] = components
	}

	globalConsumes := stringSlice(spec["consumes"])
	if len(globalConsumes) == 0 {
		globalConsumes = []string{"application/json"}
	}
	globalProduces := stringSlice(spec["produces"])
	if len(globalProduces) == 0 {
		globalProduces = []string{"application/json"}
	}

	if paths, ok := spec["paths"].(map[string]any); ok {
		convertedPaths := make(map[string]any, len(paths))
		for path, rawItem := range paths {
			item, ok := rawItem.(map[string]any)
			if !ok {
				continue
			}
			convertedItem := make(map[string]any, len(item))
			for method, rawOp := range item {
				op, ok := rawOp.(map[string]any)
				if !ok {
					convertedItem[method] = rawOp
					continue
				}
				convertedItem[method] = convertOperation(op, globalConsumes, globalProduces)
			}
			convertedPaths[path] = convertedItem
		}
		out["paths"] = convertedPaths
	}

	return out
}

func convertOperation(op map[string]any, globalConsumes, globalProduces []string) map[string]any {
	consumes := stringSlice(op["consumes"])
	if len(consumes) == 0 {
		consumes = globalConsumes
	}
	produces := stringSlice(op["produces"])
	if len(produces) == 0 {
		produces = globalProduces
	}

	out := make(map[string]any, len(op)+2)
	for key, value := range op {
		switch key {
		case "consumes", "produces", "parameters":
			continue
		case "responses":
			if responses, ok := value.(map[string]any); ok {
				converted := make(map[string]any, len(responses))
				for code, rawResp := range responses {
					if resp, ok := rawResp.(map[string]any); ok {
						converted[code] = convertResponse(resp, produces)
					} else {
						converted[code] = rawResp
					}
				}
				out["responses"] = converted
			} else {
				out["responses"] = value
			}
		default:
			out[key] = value
		}
	}

	if rawParams, ok := op["parameters"].([]any); ok {
		var params []any
		var requestBody map[string]any
		for _, rawParam := range rawParams {
			param, ok := rawParam.(map[string]any)
			if !ok {
				params = append(params, rawParam)
				continue
			}
			if param["in"] == "body" {
				requestBody = convertBodyParameter(param, consumes)
				continue
			}
			params = append(params, convertParameter(param))
		}
		if len(params) > 0 {
			out["parameters"] = params
		} else {
			delete(out, "parameters")
		}
		if requestBody != nil {
			out["requestBody"] = requestBody
		}
	}
	return out
}

func convertBodyParameter(param map[string]any, consumes []string) map[string]any {
	body := map[string]any{}
	if description, ok := param["description"]; ok {
		body["description"] = description
	}
	if required, ok := param["required"]; ok {
		body["required"] = required
	}
	content := make(map[string]any, len(consumes))
	schema := convertSchema(param["schema"])
	for _, mediaType := range consumes {
		content[mediaType] = map[string]any{"schema": schema}
	}
	body["content"] = content
	return body
}

func convertParameter(param map[string]any) map[string]any {
	out := make(map[string]any, len(param)+1)
	schema := map[string]any{}
	for key, value := range param {
		switch key {
		case "type", "format", "enum", "default", "items", "minimum", "maximum",
			"exclusiveMinimum", "exclusiveMaximum", "minLength", "maxLength", "pattern",
			"minItems", "maxItems", "uniqueItems", "multipleOf", "nullable", "x-nullable":
			schema[key] = value
		case "schema":
			if existing, ok := value.(map[string]any); ok {
				for k, v := range existing {
					schema[k] = v
				}
			}
		case "collectionFormat":
			if cf, ok := value.(string); ok {
				switch cf {
				case "multi":
					out["style"] = "form"
					out["explode"] = true
				case "pipes":
					out["style"] = "pipeDelimited"
					out["explode"] = false
				case "ssv":
					out["style"] = "spaceDelimited"
					out["explode"] = false
				default:
					out["style"] = "form"
					out["explode"] = false
				}
			}
		default:
			out[key] = value
		}
	}
	if len(schema) > 0 {
		out["schema"] = convertSchema(schema)
	}
	return out
}

func convertResponse(resp map[string]any, produces []string) map[string]any {
	out := make(map[string]any, len(resp)+1)
	rawSchema, hasSchema := resp["schema"]
	var content map[string]any
	if hasSchema {
		if schemaMap, ok := rawSchema.(map[string]any); ok && schemaMap["type"] == "file" {
			mediaType := "application/octet-stream"
			if len(produces) > 0 {
				mediaType = produces[0]
			}
			rawSchema = map[string]any{"type": "string", "contentMediaType": mediaType}
		}
		converted := convertSchema(rawSchema)
		content = make(map[string]any, len(produces))
		mediaTypes := produces
		if len(mediaTypes) == 0 {
			mediaTypes = []string{"application/json"}
		}
		for _, mediaType := range mediaTypes {
			content[mediaType] = map[string]any{"schema": converted}
		}
	}

	for key, value := range resp {
		switch key {
		case "schema":
			continue
		case "headers":
			if headers, ok := value.(map[string]any); ok {
				converted := make(map[string]any, len(headers))
				for name, rawHeader := range headers {
					if header, ok := rawHeader.(map[string]any); ok {
						converted[name] = convertHeader(header)
					} else {
						converted[name] = rawHeader
					}
				}
				out["headers"] = converted
			}
		case "examples":
			if examples, ok := value.(map[string]any); ok && content != nil {
				for mediaType, example := range examples {
					if entry, ok := content[mediaType].(map[string]any); ok {
						entry["example"] = example
					}
				}
			}
		default:
			out[key] = value
		}
	}
	if content != nil {
		out["content"] = content
	}
	return out
}

func convertHeader(header map[string]any) map[string]any {
	out := make(map[string]any, len(header))
	schema := map[string]any{}
	for key, value := range header {
		switch key {
		case "type", "format", "enum", "default", "items", "minimum", "maximum",
			"exclusiveMinimum", "exclusiveMaximum", "minLength", "maxLength", "pattern",
			"minItems", "maxItems", "uniqueItems", "multipleOf", "nullable", "x-nullable":
			schema[key] = value
		default:
			out[key] = value
		}
	}
	if len(schema) > 0 {
		out["schema"] = convertSchema(schema)
	}
	return out
}

func convertSchema(raw any) any {
	switch value := raw.(type) {
	case map[string]any:
		nullable := false
		out := make(map[string]any, len(value))
		for key, child := range value {
			switch key {
			case "nullable", "x-nullable":
				if flag, ok := child.(bool); ok && flag {
					nullable = true
				}
			case "$ref":
				if ref, ok := child.(string); ok {
					out[key] = strings.Replace(ref, "#/definitions/", "#/components/schemas/", 1)
				} else {
					out[key] = child
				}
			case "properties":
				if properties, ok := child.(map[string]any); ok {
					converted := make(map[string]any, len(properties))
					for name, prop := range properties {
						converted[name] = convertSchema(prop)
					}
					out[key] = converted
				} else {
					out[key] = child
				}
			case "items", "additionalProperties", "not":
				if _, ok := child.(map[string]any); ok {
					out[key] = convertSchema(child)
				} else {
					out[key] = child
				}
			case "allOf", "anyOf", "oneOf":
				if list, ok := child.([]any); ok {
					converted := make([]any, len(list))
					for i, item := range list {
						converted[i] = convertSchema(item)
					}
					out[key] = converted
				} else {
					out[key] = child
				}
			case "type":
				if typeName, ok := child.(string); ok && typeName == "file" {
					out["type"] = "string"
					if _, exists := value["contentMediaType"]; !exists {
						out["contentMediaType"] = "application/octet-stream"
					}
				} else {
					out[key] = child
				}
			default:
				out[key] = child
			}
		}
		if nullable {
			out = makeNullableSchema(out)
		}
		return out
	case []any:
		converted := make([]any, len(value))
		for i, item := range value {
			converted[i] = convertSchema(item)
		}
		return converted
	default:
		return raw
	}
}

func makeNullableSchema(schema map[string]any) map[string]any {
	switch typed := schema["type"].(type) {
	case string:
		schema["type"] = []any{typed, "null"}
		return schema
	case []any:
		for _, item := range typed {
			if item == "null" {
				return schema
			}
		}
		schema["type"] = append(typed, "null")
		return schema
	}
	if ref, ok := schema["$ref"]; ok {
		delete(schema, "$ref")
		schema["anyOf"] = []any{
			map[string]any{"$ref": ref},
			map[string]any{"type": "null"},
		}
		return schema
	}
	base := make(map[string]any, len(schema))
	for key, value := range schema {
		base[key] = value
	}
	return map[string]any{"anyOf": []any{base, map[string]any{"type": "null"}}}
}

func convertSecurityScheme(scheme map[string]any) map[string]any {
	out := make(map[string]any, len(scheme))
	for key, value := range scheme {
		out[key] = value
	}
	if out["type"] == "apiKey" && out["in"] == "header" && out["name"] == "Authorization" {
		out["type"] = "http"
		out["scheme"] = "bearer"
		out["bearerFormat"] = "JWT"
		delete(out, "in")
		delete(out, "name")
	}
	return out
}

func stringSlice(raw any) []string {
	switch values := raw.(type) {
	case []any:
		out := make([]string, 0, len(values))
		for _, value := range values {
			if s, ok := value.(string); ok {
				out = append(out, s)
			}
		}
		return out
	case []string:
		return append([]string(nil), values...)
	default:
		return nil
	}
}
